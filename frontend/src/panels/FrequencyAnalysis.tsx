import { message, useText } from '../language';
import { useEffect, useMemo, useRef, useState } from 'react';
import uPlot from 'uplot';
import { notifications } from '@mantine/notifications';
import 'uplot/dist/uPlot.min.css';
import { ApiError, NetworkError, body, request } from '../api/client';
import { decodeFrame } from '../api/frame';
import type { FrameArray } from '../api/frame';
import type { Lane } from '../api/types';
import type { SpectralView } from '../state/spectralViews';
import type { TfSelection } from '../state/tfSelection';

type Method = 'frame' | 'welch' | 'full';
type Statistic = 'mean' | 'median' | 'p10' | 'p90' | 'max';
type Unit = 'dbfs' | 'db_per_hz';
type SpectrumStat = Statistic | 'frame' | 'full';
export interface Curve { id: string; label: string; stat?: SpectrumStat; frequencies: number[]; values: number[] }
export interface AnalyzerSpectrumResult { id: string; lane: string; label: string; unit: string; curves: Curve[] }
type AnalysisLane = Pick<Lane, 'id' | 'name' | 'sr' | 'samples' | 'offset' | 'version'>;
type AnalysisView = Pick<SpectralView, 'n_fft' | 'win_length' | 'hop' | 'window' | 'window_param'>;
type AnalysisSource = { lane: AnalysisLane; view: AnalysisView };
export function sampleIndex(time: number, offset: number, sr: number): number {
  const scaled = (time - offset) * sr;
  const lower = Math.floor(scaled);
  return scaled - lower === 0.5 ? (lower % 2 === 0 ? lower : lower + 1) : Math.round(scaled);
}
export function alignedCurves(curves: Curve[], logarithmic: boolean): uPlot.AlignedData {
  const tables: uPlot.AlignedData[] = curves.map(curve => {
    const start = logarithmic && curve.frequencies[0] === 0 ? 1 : 0;
    return [curve.frequencies.slice(start), curve.values.slice(start)];
  });
  return tables.length ? uPlot.join(tables, tables.map(() => [0])) : [[], []];
}
const palette = ['#4aa3ff', '#3ddc97', '#ffd166', '#ef88c3', '#b4a2ff', '#ff986b'];

export function FrequencyAnalysis({ visible, playing, lanes, views, selectedView, channels, selection, playhead, seek, tfSelection, analyzerSpectra, selectedSpectrum, onSelectSpectrum }: {
  visible: boolean; playing: boolean; lanes: Lane[]; views: SpectralView[]; selectedView: string; channels: Record<string, number>;
  selection: [number, number] | null; tfSelection?: TfSelection | null; playhead: number; seek: (seconds: number) => void;
  analyzerSpectra: AnalyzerSpectrumResult[]; selectedSpectrum: string; onSelectSpectrum: (id: string) => void;
}) {
  const t = useText();
  const [mode, setMode] = useState<Method | 'auto'>('auto');
  const [stats, setStats] = useState<Statistic[]>(['mean']);
  const [unit, setUnit] = useState<Unit>('dbfs');
  const [activeOnly, setActiveOnly] = useState(false);
  const [logarithmic, setLogarithmic] = useState(false);
  const [result, setResult] = useState<{ curves: Curve[]; unit: string; peak?: string }>({ curves: [], unit: 'dBFS' });
  const [held, setHeld] = useState<{ curves: Curve[]; unit: string; slot: number }[]>([]);
  const [style, setStyle] = useState('line');
  const [reference, setReference] = useState(0);
  const [channel, setChannel] = useState(-1);
  const selectedLaneId = views.find(v => v.id === selectedView)?.laneId;
  const currentLane = lanes.find(l => l.id === selectedLaneId);
  const override = currentLane && channel < currentLane.channels && !tfSelection ? channel : -1;
  const overrideId = currentLane?.id;
  const analyzerSpectrum = analyzerSpectra.find(item => item.id === selectedSpectrum);
  const { curves: live, unit: rawUnit } = analyzerSpectrum ?? result;
  const displayUnit = reference ? 'dB rel.' : rawUnit;
  const curves = useMemo(() => {
    const shown = [...live, ...held.filter(set => set.unit === rawUnit).flatMap(set => set.curves)];
    return reference ? shown.map(c => ({ ...c, values: c.values.map(v => v - reference) })) : shown;
  }, [live, held, rawUnit, reference]);
  const hold = () => {
    let slot = 1;
    while (held.some(set => set.slot === slot)) slot++;
    setHeld([...held, { slot, unit: rawUnit, curves: live.map(c => ({ ...c, id: slot + ':' + c.id, label: 'H' + slot + ' · ' + c.label })) }]);
  };
  const copy = () => {
    const table = alignedCurves(curves, false);
    const rows = [['Hz', ...curves.map(c => c.label + (c.stat ? ' · ' + c.stat : '') + ' (' + displayUnit + ')')].join('\t')];
    for (let i = 0; i < table[0].length; i++) rows.push(table.map(column => column[i]).join('\t'));
    void navigator.clipboard.writeText(rows.join('\n')).then(() => notifications.show({ message: message('Spectrum copied') }));
  };
  const frequencySelection = analyzerSpectrum ? null : tfSelection;
  const [pending, setPending] = useState(false);
  const plotRoot = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | null>(null);
  const analysisKey = JSON.stringify(lanes.filter(lane => !tfSelection || lane.id === tfSelection.laneId).flatMap(lane => {
    const view = views.find(item => item.id === (tfSelection?.viewId ?? selectedView) && item.laneId === lane.id) ?? views.find(item => item.laneId === lane.id);
    if (!view) return [];
    return [{ lane: { id: lane.id, name: lane.name, sr: lane.sr, samples: lane.samples, offset: lane.offset, version: lane.version },
      view: { n_fft: view.n_fft, win_length: view.win_length, hop: view.hop, window: view.window, window_param: view.window_param } }];
  }));
  const chosenViews = useMemo(() => JSON.parse(analysisKey) as AnalysisSource[], [analysisKey]);
  const analysisSelection = tfSelection ? [tfSelection.t0, tfSelection.t1] as [number, number] : selection;
  const selectionKey = JSON.stringify(analysisSelection && analysisSelection[1] > analysisSelection[0] ? analysisSelection : null);
  const timeSelection = useMemo(() => JSON.parse(selectionKey) as [number, number] | null, [selectionKey]);
  const ranges = useMemo(() => chosenViews.flatMap(({ lane, view }) => {
    const start = timeSelection ? Math.max(timeSelection[0], lane.offset) : lane.offset;
    const end = Math.min(timeSelection ? timeSelection[1] : Infinity, lane.offset + lane.samples / lane.sr);
    const count = sampleIndex(end, lane.offset, lane.sr) - sampleIndex(start, lane.offset, lane.sr);
    return count > 0 ? [{ lane, view, start, end, count }] : [];
  }), [chosenViews, timeSelection]);
  // A short interval still has a spectrum, but cannot contain a complete Welch window.
  const method = mode !== 'auto' ? mode : !timeSelection ? 'frame'
    : ranges.some(({ count, view }) => count < view.win_length) ? 'full' : 'welch';
  const tracking = playing && method === 'frame';
  const [sampledTime, setSampledTime] = useState(playhead);
  const latest = useRef({ playhead, pending });
  latest.current = { playhead, pending };
  useEffect(() => {
    if (!tracking || !visible || analyzerSpectrum) return;
    setSampledTime(latest.current.playhead);
    // Let a slow response reach the chart, then skip straight to the current playhead.
    const timer = window.setInterval(() => {
      if (!latest.current.pending) setSampledTime(latest.current.playhead);
    }, 1000 / 12);
    return () => window.clearInterval(timer);
  }, [tracking, visible, analyzerSpectrum]);
  const time = method === 'frame' ? tracking ? sampledTime : playhead : 0;
  const [draft, setDraft] = useState<string | null>(null);
  useEffect(() => {
    if (!visible || analyzerSpectrum) return;
    const controller = new AbortController();
    const eligible = method === 'frame'
      ? chosenViews.filter(({ lane }) => time >= lane.offset && sampleIndex(time, lane.offset, lane.sr) < lane.samples)
        .map(source => ({ ...source, start: time, end: time + 1 / source.lane.sr }))
      : ranges.filter(({ count, view }) => method === 'full' || count >= view.win_length);
    if (!eligible.length) { setResult({ curves: [], unit: 'dBFS' }); setPending(false); return () => controller.abort(); }
    setPending(true);
    const analyze = () => Promise.all(eligible.map(async ({ lane, view, start, end }) => {
      const params = { t0: start, t1: end,
        channel: tfSelection ? tfSelection.channel : overrideId === lane.id && override >= 0 ? override : channels[lane.id] ?? 0, method, n_fft: view.n_fft, win_length: view.win_length, hop: view.hop,
        window: method === 'full' ? 'boxcar' : view.window, window_param: view.window_param, stats, unit, active_only: activeOnly };
      const response = await request(`/lanes/${lane.id}/spectrum`, { ...body(params), signal: controller.signal });
      const { arrays, header } = decodeFrame(await response.arrayBuffer());
      const data = arrays as Record<string, FrameArray>;
      const frequencies = Array.from(data.freqs.data); const values = data.values.data;
      const curves = (header.stats as SpectrumStat[]).map((stat, index) => ({ id: `${lane.id}:${stat}`, label: lane.name, stat, frequencies, values: Array.from(values.slice(index * frequencies.length, (index + 1) * frequencies.length)) }));
      return { lane: lane.id, curves, peak: header.peak as string | null, unit: { dbfs: 'dBFS', db_per_hz: 'dB/Hz', db: 'dB' }[header.unit as 'dbfs' | 'db_per_hz' | 'db'] };
    })).then(results => {
      if (controller.signal.aborted) return;
      const primary = results.find(r => r.lane === overrideId) ?? results[0];
      setResult({ curves: results.flatMap(item => item.curves), unit: primary.unit, peak: primary.peak ?? undefined });
      setPending(false);
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      setResult(old => ({ ...old, curves: [] }));
      setPending(false);
      if (error instanceof NetworkError) notifications.show({ title: message('Request failed'), message: error.message, color: 'red' });
      else if (!(error instanceof ApiError)) throw error;
    });
    // A drag can change the interval every animation frame. Coalesce it before starting DSP.
    if (method !== 'frame' && timeSelection) {
      const timer = window.setTimeout(() => void analyze(), 85);
      return () => { window.clearTimeout(timer); controller.abort(); };
    }
    void analyze();
    return () => controller.abort();
  }, [visible, timeSelection, chosenViews, channels, ranges, time, method, mode, stats, unit, activeOnly, tfSelection?.channel, analyzerSpectrum, overrideId, override]);
  useEffect(() => {
    const root = plotRoot.current; if (!root || !curves.length) return;
    const data = alignedCurves(curves, logarithmic);
    const options: uPlot.Options = {
      width: Math.max(1, root.clientWidth), height: Math.max(100, root.clientHeight),
      scales: { x: { time: false, distr: logarithmic ? 3 : 1, ...(frequencySelection ? { range: [logarithmic ? Math.max(frequencySelection.f_lo, 1e-6) : frequencySelection.f_lo, frequencySelection.f_hi] as [number, number] } : {}) }, y: { auto: true } },
      axes: [{ label: t('Frequency (Hz)'), stroke: '#d7dbe0', grid: { stroke: '#343941', width: 1 } },
        { label: displayUnit, stroke: '#d7dbe0', grid: { stroke: '#343941', width: 1 } }],
      series: [{ label: 'Hz' }, ...curves.map((curve, index) => ({
        label: curve.stat ? curve.label + ' · ' + t(curve.stat) : curve.label,
        stroke: palette[index % palette.length], width: 1.5, spanGaps: true,
        ...(style === 'line' ? {} : { fill: palette[index % palette.length] + (style === 'bars' ? 'aa' : '44'), fillTo: -Infinity }),
        ...(style === 'bars' ? { paths: uPlot.paths.bars?.({ size: [.9, 12] }) } : {}) }))],
      legend: { show: true },
    };
    const chart = new uPlot(options, data, root); plot.current = chart;
    const observer = new ResizeObserver(() => chart.setSize({ width: Math.max(1, root.clientWidth), height: Math.max(100, root.clientHeight) }));
    observer.observe(root);
    return () => { observer.disconnect(); chart.destroy(); plot.current = null; };
  }, [t, curves, style, logarithmic, displayUnit, frequencySelection?.f_lo, frequencySelection?.f_hi]);
  return <div className="frequency-analysis">
    <div className="frequency-controls">
      {analyzerSpectra.length > 0 && <label>{t('Spectrum source')} <select value={analyzerSpectrum?.id ?? ''} onChange={event => onSelectSpectrum(event.currentTarget.value)}>
        <option value="">{t('Lane analysis')}</option>
        {analyzerSpectra.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select></label>}
      {!analyzerSpectrum && <><label title={t('Auto follows the playhead. Drag on a lane to analyze an interval. Click to return to a single frame.')}>{t('Method')} <select aria-label={t('Analysis method')} value={mode} onChange={event => setMode(event.target.value as typeof mode)}>
        <option value="auto">{t('Auto')}</option><option value="frame">{t('Frame')}</option><option value="welch">Welch</option><option value="full">{t('Full')}</option></select></label>
      {method === 'frame' ? <label className="analysis-scope">{mode === 'auto' ? t('Frame') : t('Playhead')}
        <input type="number" step="any" aria-label={t('Frame time (s)')} disabled={tracking}
          value={draft ?? time.toFixed(6)} onChange={e => setDraft(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') setDraft(null);
          }}
          onBlur={e => {
            if (draft !== null && e.currentTarget.value !== '' && !tracking) seek(e.currentTarget.valueAsNumber);
            setDraft(null);
          }}/> s
      </label> : <span className="analysis-scope">
        {mode === 'auto' && (method === 'welch' ? 'Welch · ' : t('Full') + ' · ')}{timeSelection
          ? timeSelection[0].toFixed(3) + ' – ' + timeSelection[1].toFixed(3) + ' s' : t('Whole lane')}
      </span>}
      {method === 'welch' && <><label>{t('Unit')} <select aria-label={t('Analysis unit')} value={unit} onChange={event => setUnit(event.target.value as Unit)}><option value="dbfs">dBFS</option><option value="db_per_hz">dB/Hz</option></select></label><label><input type="checkbox" checked={activeOnly} onChange={event => setActiveOnly(event.target.checked)} /> {t('Active only')}</label>
        {(['mean', 'median', 'p10', 'p90', 'max'] as Statistic[]).map(stat => <label key={stat}><input type="checkbox" checked={stats.includes(stat)} onChange={event => setStats(old => event.target.checked ? [...old, stat] : old.length > 1 ? old.filter(value => value !== stat) : old)} /> {t(stat)}</label>)}</>}</>}
      <label title={t('Frequency axis')}>{t('Axis')} <select aria-label={t('Frequency axis')} value={logarithmic ? 'log' : 'linear'} onChange={event => setLogarithmic(event.target.value === 'log')}><option value="linear">{t('Linear')}</option><option value="log">{t('Log')}</option></select></label>
      {!analyzerSpectrum && !tfSelection && currentLane && currentLane.channels > 1 && <label>{t('Channel')}
        <select aria-label={t('Spectrum channel')} value={override} onChange={e => setChannel(Number(e.target.value))}>
          <option value={-1}>{t('Auto')}</option>{Array.from({length:currentLane.channels}, (_, i) => <option key={i} value={i}>{i+1}</option>)}
        </select></label>}
      <select aria-label={t('Spectrum style')} value={style} onChange={e => setStyle(e.target.value)}>
        <option value="line">{t('Line')}</option><option value="area">{t('Area')}</option><option value="bars">{t('Bars')}</option>
      </select>
      <label title={t('Subtract a reference level from displayed values')}>{t('Ref')}
        <input aria-label={t('Spectrum reference')} type="number" value={reference} onChange={e => setReference(Number(e.target.value))}/> dB</label>
      <button disabled={held.length === 8 || !live.length || pending} onClick={hold}>{t('Hold')}</button>
      {held.map(({slot,unit}) => <button key={slot} title={t('Remove hold') + ' ' + slot + ' (' + unit + ')'}
        onClick={() => setHeld(held.filter(set => set.slot !== slot))}>H{slot} ×</button>)}
      <button disabled={!curves.length} onClick={copy}>{t('Copy TSV')}</button>
      {!analyzerSpectrum && live.length > 0 && result.peak && <span className="lab-peak" title={t('Strongest non-DC peak · first statistic')}>{result.peak}</span>}
      {!analyzerSpectrum && pending && !live.length && <span role="status">{t('Analyzing…')}</span>}
    </div>
    <div className="frequency-plot" ref={plotRoot} aria-label={t('Frequency analysis plot')} data-curve-ids={curves.map(curve => curve.id).join(',')} data-unit={displayUnit} data-series-count={curves.length} data-point-count={analyzerSpectrum?.curves.at(0)?.frequencies.length} />
    {!curves.length && !pending && <div className="frequency-empty">{t('No spectrum available for the current time or selection.')}</div>}
  </div>;
}
