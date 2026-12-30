import { zh } from '../messages';
import { message, useText } from '../language';
import { useEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { notifications } from '@mantine/notifications';
import uPlot from 'uplot';
import { ApiError, NetworkError, body, request } from '../api/client';
import { decodeFrame, type FrameArray } from '../api/frame';
import type { EqBand, EqPreview, Lane } from '../api/types';
import type { TfSelection } from '../state/tfSelection';

type Result = {
  arrays: Record<string, FrameArray>;
  origin: number;
  metrics: Record<string, number | null>;
  locations: Record<string, number>;
};
type Range = { t0: number; t1: number };
type Target = { lane: Lane; interval: [number, number] | null; channel: number; visible: boolean };
function useMeasurement<T extends {kind: Mode | 'eq'}>(lane: Lane, options: T, enabled: boolean) {
  const key = JSON.stringify(options);
  const responseCurve = options.kind === 'eq';
  const [response, setResponse] = useState<{ data: Result; key: string; version: number }>();
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void request('/lanes/' + lane.id + '/analysis', { ...body(JSON.parse(key)), signal: controller.signal })
        .then(r => r.arrayBuffer()).then(buffer => {
          if (controller.signal.aborted) return;
          const { arrays, header } = decodeFrame(buffer);
          setResponse({ data: { ...header, arrays } as Result, key, version: lane.version });
        }).catch((error: unknown) => {
          if (controller.signal.aborted || error instanceof ApiError) return;
          if (!(error instanceof NetworkError)) throw error;
          notifications.show({ title: message('Analysis failed'), message: error.message, color: 'red' });
        });
    }, responseCurve ? 0 : 85);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [lane.id, lane.version, key, enabled, responseCurve]);
  return enabled && response?.version === lane.version && (responseCurve || response.key === key) ? response.data : undefined;
}
function intervalOf(lane: Lane, interval: Target['interval'], all: boolean): Range {
  const end = lane.offset + lane.samples / lane.sr;
  return interval && !all ? { t0: Math.max(lane.offset, interval[0]), t1: Math.min(end, interval[1]) } : { t0: lane.offset, t1: end };
}
function Scope({ range, all, change, selected }: { range: Range; all: boolean; change: (all: boolean) => void; selected: boolean }) {
  const t = useText();
  return <>
    <select aria-label={t('Analysis range')} value={all || !selected ? 'all' : 'time'} onChange={e => change(e.target.value === 'all')}>
      <option value="time" disabled={!selected}>{t('Selection · time')}</option><option value="all">{t('Whole lane')}</option>
    </select>
    <span className="lab-range">{range.t1 > range.t0 ? range.t0.toFixed(3) + ' – ' + range.t1.toFixed(3) + ' s' : t('Outside lane')}</span>
  </>;
}
function Channel({ count, channel, onChange, label }: { count: number; channel: number; onChange: (c: number) => void; label: string }) {
  return <label>{label}<select aria-label={label} value={channel} onChange={e => onChange(Number(e.target.value))}>
    {Array.from({ length: count }, (_, i) => <option key={i} value={i}>{i + 1}</option>)}
  </select></label>;
}

const filters = { peak: 'Peak', low_shelf: 'Low shelf', high_shelf: 'High shelf', lowpass: 'Low pass', highpass: 'High pass', notch: 'Notch', bandpass: 'Band pass' } as const;
const adjustable = (kind: EqBand['kind']) => ['peak','low_shelf','high_shelf'].includes(kind);
function suggestedBand(sr: number, selection?: TfSelection): EqBand {
  const hz = selection ? Math.round((selection.f_lo + selection.f_hi) / 2) : Math.min(1000, sr/4);
  return { kind: 'peak', hz: Math.max(1, Math.min(hz, sr/2-1)), gain_db: 0,
    q: selection ? Math.max(.1, Math.min(100, Math.round(10 * hz / (selection.f_hi - selection.f_lo)) / 10)) : 1 };
}
function Numeric({ label, value, min, max, step, change }: { label: string; value: number; min: number; max: number; step: number; change: (value: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return <label>{label}<input type="number" min={min} max={max} step={step} value={draft ?? value}
    onChange={e => {
      setDraft(e.target.value);
      const next = e.target.valueAsNumber;
      if (next >= min && next <= max) change(next);
    }} onBlur={() => setDraft(null)} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} /></label>;
}

export function SelectionEq({ lane, interval, visible, channel, selection, preview, commit, disabled, playing }: Target & {
  selection?: TfSelection; preview: (p: EqPreview, wet?: boolean) => void; commit: (p: EqPreview) => void; disabled: boolean; playing: boolean;
}) {
  const t = useText();
  const [bands, setBands] = useState<EqBand[]>(() => [suggestedBand(lane.sr,selection)]);
  const [index, setIndex] = useState(0);
  const [all, setAll] = useState(false);
  const [customChannel, setCustomChannel] = useState<number>();
  const target = customChannel ?? channel;
  const range = intervalOf(lane, interval, all);
  const parameters = { ...range, channel: target, bands };
  const valid = range.t1 > range.t0 && lane.sr >= 4;
  const result = useMeasurement(lane, { kind: 'eq', ...parameters }, visible && valid);
  const drag = useRef<number | null>(null);
  const band = bands[index];
  const update = (patch: Partial<EqBand>, i = index) => setBands(old => old.map((b, k) => k === i ? { ...b, ...patch } : b));
  const high = lane.sr / 2, low = Math.min(10, high/10);
  const X = (hz: number) => 100 * Math.log(hz/low) / Math.log(high/low);
  const Y = (db: number) => (24 - Math.min(24, Math.max(-24,db))) * 100/48;
  const frequencies = result?.arrays.x.data;
  const values = result?.arrays.Gain.data;
  const path = frequencies && values ? Array.from(frequencies, (f, i) => X(f) + ',' + Y(values[i])).join(' ') : '';
  const at = (event: PointerEvent<HTMLDivElement>, i: number) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = Math.max(0,Math.min(1,(event.clientX-rect.left)/rect.width));
    const y = Math.max(0,Math.min(1,(event.clientY-rect.top)/rect.height));
    const gain = Math.round((24 - 48*y)*10)/10;
    update({ hz: Math.max(1,Math.min(high-1,Math.round(low*(high/low)**x))), gain_db: adjustable(bands[i].kind) ? gain : 0 },i);
  };
  const reset = () => { setIndex(0); setBands([suggestedBand(lane.sr,selection)]); setAll(false); setCustomChannel(undefined); };
  return <section aria-label={t('Selection equalizer')} className="audio-lab eq">
    <div className="lab-bar">
      <Scope range={range} selected={!!interval} all={all} change={setAll} />
      {lane.channels > 1 && lane.channels <= 2 && <Channel label={t('EQ channel')} count={lane.channels} channel={target} onChange={setCustomChannel} />}
      <span className="lab-grow" />
      <button disabled={!valid || disabled} onClick={() => preview(parameters,false)}>{t('Original')}</button>
      <button disabled={!valid || disabled} onClick={() => preview(parameters,true)}>{t('Preview EQ')}</button>
      {playing && <button onClick={() => preview(parameters)}>{t('Stop preview')}</button>}
      <button className="lab-primary" disabled={!valid || disabled || playing} onClick={() => commit(parameters)}>{t('Apply EQ')}</button>
    </div>
    <div className="eq-plot" aria-label={t('Equalizer response')} onPointerDown={e => {
      if (e.button !== 0) return;
      const point = (e.target as HTMLElement).closest<HTMLElement>('[data-band]');
      const i = point ? Number(point.dataset.band) : index;
      e.currentTarget.setPointerCapture(e.pointerId); drag.current = i; setIndex(i);
      if (!point) at(e,i);
    }} onPointerMove={e => { if (drag.current !== null) at(e,drag.current); }}
      onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        {[12,0,-12].map(d => <line key={d} x1={0} x2={100} y1={Y(d)} y2={Y(d)} stroke={d ? '#35434c' : '#687b89'} vectorEffect="non-scaling-stroke" />)}
        {path && <polyline points={path} stroke="#69e0c3" strokeWidth="2" vectorEffect="non-scaling-stroke" fill="none" />}
      </svg>
      {[20,50,100,200,500,1000,2000,5000,10000,20000].filter(f => f<high).map(f =>
        <span key={f} style={{left: X(f)+'%'}} data-label={f < 1000 ? f : f/1000+'k'} />)}
      <small>+24 dB</small><small>−24 dB</small>
      {bands.map((b,i) => <button key={i} data-band={i} aria-label={t('EQ point')+' '+(i+1)} className={index===i?'selected':''}
        style={{ left: Math.max(0,X(b.hz))+'%', top: Y(adjustable(b.kind)?b.gain_db:0)+'%' }}
        onClick={() => setIndex(i)}>{i+1}</button>)}
    </div>
    <div className="lab-bar">
      <select aria-label={t('EQ band')} value={index} onChange={e => setIndex(Number(e.target.value))}>{bands.map((_,i) => <option key={i} value={i}>{t('Band')} {i+1}</option>)}</select>
      <button title={t('Add EQ band')} disabled={bands.length===8} onClick={() => { setIndex(bands.length); setBands([...bands,{...suggestedBand(lane.sr),hz:Math.min(high-1,band.hz*2)}]); }}>+</button>
      <button title={t('Remove EQ band')} disabled={bands.length===1} onClick={() => { setBands(bands.filter((_,i)=>i!==index)); setIndex(0); }}>−</button>
      <select aria-label={t('EQ filter')} value={band.kind} onChange={e => update({kind:e.target.value as EqBand['kind']})}>{Object.entries(filters).map(([kind,label]) => <option key={kind} value={kind}>{t(label)}</option>)}</select>
      <Numeric label="Hz" value={band.hz} min={1} max={high-1} step={1} change={hz=>update({hz})}/>
      <Numeric label="Q" value={band.q} min={.1} max={100} step={.1} change={q=>update({q})}/>
      {adjustable(band.kind) && <Numeric label="dB" value={band.gain_db} min={-24} max={24} step={.1} change={gain_db=>update({gain_db})}/>}
      <button onClick={reset}>{selection?t('Fit to box'):t('Reset EQ')}</button>
    </div>
  </section>;
}

type Mode = 'levels' | 'loudness' | 'phase' | 'diagnostics';
type Locate = (start: number, end?: number) => void;
const colors = ['#64dbbf','#ffd166'];
function MeasurementPlot({ result, mode, playhead, locate }: { result: Result; mode: Mode; playhead: number; locate: Locate }) {
  const t = useText();
  const root = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | null>(null);
  const click = useRef(locate);
  click.current = locate;
  const hist = mode === 'levels';
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const names = Object.keys(result.arrays).filter(key => key !== 'x');
    const data: uPlot.AlignedData = [Array.from(result.arrays.x.data), ...names.map(name =>
      Array.from(result.arrays[name].data,v => Number.isFinite(v) ? v : null))];
    if (!data[0].length) return;
    const size = () => ({width: Math.max(1,element.clientWidth), height: Math.max(94,element.clientHeight)});
    const chart = new uPlot({
      ...size(), scales: { x:{time:false}, y: mode==='phase'?{range:[-1.05,1.05]}:{auto:true} },
      axes: [{ stroke:'#d7dbe0',size:27,grid:{stroke:'#333942'} },{stroke:'#d7dbe0',size:52,grid:{stroke:'#333942'}}],
      series: [{label:hist?'dB':'s'},...names.map((label,i) => ({
        label, stroke:colors[i],width:1.5,points:{show:data[0].length===1},
        ...(hist ? {fill:colors[i],paths:uPlot.paths.bars?.({size:[.85,32]})} : {}),
      }))],legend:{show:false},
    },data,element);
    plot.current=chart;
    if (!hist) chart.over.onclick = e => click.current(result.origin + chart.posToVal(e.clientX-chart.over.getBoundingClientRect().left,'x'));
    const observer = new ResizeObserver(() => chart.setSize(size()));
    observer.observe(element);
    return () => { observer.disconnect(); chart.destroy(); plot.current=null; };
  }, [result,hist,mode]);
  useEffect(() => {
    const chart=plot.current;
    if (!chart || hist) return;
    chart.setCursor({left: chart.valToPos(playhead-result.origin,'x'),top:0});
  }, [playhead,hist,result]);
  return <div className="measurement-plot" aria-label={t('Analysis graph')} ref={root}/>;
}

function formatMeasurement(value: number | null): string { return value === null ? '—' : String(Number(value.toFixed(4))); }

function Readings({result,mode,playhead,locate,sr,windowMs}: {
  result: Result; mode: Mode; playhead: number; locate: Locate; sr: number; windowMs: number;
}) {
  const t = useText();
  const metricLabel = (name: string) => Object.hasOwn(zh, name) ? t(name as keyof typeof zh) : name;
  const [page,setPage]=useState(0);
  const {metrics,locations,arrays,origin}=result;
  const at=playhead-origin;
  const live=mode==='phase'||mode==='loudness';
  const i=live && at>=0 ? (mode==='phase'?Math.floor(at*sr/Math.max(1,Math.round(sr*windowMs/1000))):Math.floor((at+.0000001)*10)-4) : -1;
  const labels=['Clip','Click','Silence'] as const;
  const count=mode==='diagnostics'?arrays.events.shape[0]:0;
  const copy = () => {
    const lines=Object.entries(metrics).map(([name,value])=>name+'\t'+formatMeasurement(value));
    if (mode==='diagnostics') {
      lines.push('Event\tStart (s)\tEnd (s)');
      const data=arrays.events.data;
      for(let j=0;j<count;j++)lines.push([labels[data[3*j+2]],origin+data[3*j],origin+data[3*j+1]].join('\t'));
    }
    void navigator.clipboard.writeText(lines.join('\n')).then(() => notifications.show({message:message('Analysis copied')}));
  };
  return <>
    <div className="lab-bar">
      {live && Object.keys(arrays).filter(k=>k!=='x').map((key,j)=>{
        const v=arrays[key].data[i];
        return <span key={key} style={{color:colors[j]}}>{metricLabel(key)} {Number.isFinite(v)?v.toFixed(2):'—'}{mode==='loudness'?' LUFS':''}</span>;
      })}
      {mode==='levels'&& <span>{t('RMS histogram · dB / % of windows')}</span>}
      {mode==='loudness'&& <span>400 ms / 3 s · LUFS</span>}
      {live && <span className="lab-range">{t('Time from')} {origin.toFixed(3)} s</span>}
      <span className="lab-grow"/><button onClick={copy}>{t('Copy statistics')}</button>
    </div>
    {mode==='diagnostics' ? <>
      <div className="lab-bar">{Object.entries(metrics).map(([key,value])=><span key={key}>{metricLabel(key)} · {value}</span>)}
        <span>{t('Suspected events · select to locate')}</span>
        {count>12 && <><button disabled={page===0} onClick={()=>setPage(page-1)}>{t('Previous')}</button>
          {page+1} / {Math.ceil(count/12)}<button disabled={12*(page+1)>=count} onClick={()=>setPage(page+1)}>{t('Next')}</button></>}
      </div>
      <div className="diagnostic-list">
        {Array.from({length:Math.min(12,count-12*page)},(_,j)=>{
          const offset=(page*12+j)*3;
          const values=arrays.events.data;
          const a=origin+values[offset],b=origin+values[offset+1];
          return <button key={offset} onClick={()=>locate(a,b)}>{t(labels[values[offset+2]])} · {a.toFixed(4)} s · {((b-a)*1000).toFixed(2)} ms</button>;
        })}
      </div>
    </> : <div className="lab-detail">
      <div className="measurement">
        {arrays.x.data.length ? <MeasurementPlot result={result} mode={mode} playhead={playhead} locate={locate}/> :
          <p>{t('Integrated and momentary loudness need at least 400 ms.')}</p>}
        {mode==='loudness' && arrays.x.data.length<27 && <small>{t('Short-term and LRA need at least 3 s.')}</small>}
      </div>
      <div className="lab-metrics">{Object.entries(metrics).map(([name,value])=>{
        const content=<><span>{metricLabel(name)}</span><strong>{formatMeasurement(value)}</strong></>;
        return name in locations ? <button key={name} title={t('Go to sample')} onClick={()=>locate(locations[name])}>{content}</button> :
          <div key={name}>{content}</div>;
      })}</div>
    </div>}
  </>;
}

export function Inspect({lane,interval,visible,channel,playhead,locate}:Target&{playhead:number;locate:Locate}) {
  const t = useText();
  const [mode,setMode]=useState<Mode>('levels');
  const [all,setAll]=useState(false);
  const [selected,setSelected]=useState<number>();
  const [other,setOther]=useState(1);
  const [ms,setMs]=useState(50);
  const [sine,setSine]=useState(false);
  const [threshold,setThreshold]=useState(-50);
  const [duration,setDuration]=useState(150);
  const [factor,setFactor]=useState(8);
  const c=selected??channel;
  const pair=other===c?(c===0?1:0):other;
  const range=intervalOf(lane,interval,all);
  const paired=mode==='phase'||mode==='loudness';
  const compare=paired&&lane.channels>1?pair:undefined;
  const mono=mode==='phase'&&lane.channels<2;
  const opts = {
    ...range, kind:mode, channel:c, compare,
    ...(mode==='levels' || mode==='phase' ? {window_ms:ms} : {}),
    ...(mode==='levels' ? {sine_reference:sine} : {}),
    ...(mode==='diagnostics' ? {silence_db:threshold,silence_ms:duration,click_factor:factor} : {}),
  };
  const result=useMeasurement(lane,opts,visible&&!mono&&range.t1>range.t0);
  return <section aria-label={t('Signal inspection')} className="audio-lab">
    <div className="lab-bar modes">
      {(['levels','loudness','phase','diagnostics'] as const).map(key=><button key={key} aria-pressed={mode===key} onClick={()=>setMode(key)}>
        {{levels:t('Amplitude'),phase:t('Phase'),loudness:t('Loudness'),diagnostics:t('Diagnostics')}[key]}</button>)}
      <span className="lab-grow"/>
      <Scope range={range} all={all} selected={!!interval} change={setAll}/>
    </div>
    <div className="lab-bar">
      {lane.channels>1&&<Channel label={t('Channel')} count={lane.channels} channel={c} onChange={setSelected}/>}
      {compare!==undefined&&<Channel label={t('Compare')} count={lane.channels} channel={compare} onChange={setOther}/>}
      {(mode==='levels'||mode==='phase')&& !mono && <Numeric label={t('Window (ms)')} value={ms} min={1} max={10000} step={1} change={v=>setMs(Math.round(v))}/>}
      {mode==='levels'&&<label>{t('RMS ref')}<select value={sine?'sine':'square'} onChange={e=>setSine(e.target.value==='sine')}><option value="square">{t('FS square')}</option><option value="sine">{t('FS sine')}</option></select></label>}
      {mode==='diagnostics'&&<>
        <Numeric label={t('Silence (dBFS)')} value={threshold} min={-160} max={0} step={1} change={setThreshold}/>
        <Numeric label={t('Minimum (ms)')} value={duration} min={10} max={60000} step={10} change={v=>setDuration(Math.round(v))}/>
        <Numeric label={t('Click threshold (×)')} value={factor} min={2} max={100} step={1} change={setFactor}/>
      </>}
    </div>
    {mono && <p>{t('Phase comparison requires two channels. This lane is mono.')}</p>}
    {result && <Readings key={JSON.stringify(opts)+lane.version} result={result} mode={mode}
      playhead={playhead} locate={(start,end) => {
        if (mode==='diagnostics' && !interval) setAll(true);
        locate(start,end);
      }} sr={lane.sr} windowMs={ms}/>}
  </section>;
}
