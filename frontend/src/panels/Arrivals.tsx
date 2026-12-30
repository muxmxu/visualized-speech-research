import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { json } from '../api/client';
import type { Lane } from '../api/types';
import { LanguageSwitch, useText } from '../language';
import { RirSpectra } from './RirSpectra';
import './Arrivals.css';

export interface RirDisplay {
  view: 'arrivals' | 'stft'; channel: number; geometry: string | null; lanes?: string[];
}
interface Tap { sample: number; db: number; value?: number; path?: string }
interface Trace { sr: number; anchor: number | null; peaks: Tap[]; total: number }
interface Result {
  tracks: (Trace & { lane: string })[];
  geometry: (Trace & { reflection: number; latency_ms: number }) | null;
}
interface Row extends Trace { name: string; source?: Lane; color: string }
const palette = ['#48dda1', '#ab9bf3', '#f1ad66', '#65cbdc', '#ee8da8'];
const ms = (sample: number, sr: number) => 1000 * sample / sr;
const tau = (sample: number) => Number.isInteger(sample) ? String(sample) : sample.toFixed(2);

export function Arrivals({ lanes, display, update, close, inspect }: {
  lanes: Lane[]; display: RirDisplay; update: (next: RirDisplay) => void; close: () => void;
  inspect: (lane: Lane, channel: number, sample: number) => void;
}) {
  const t = useText();
  const upload = useRef<HTMLInputElement>(null);
  const { channel, geometry, view } = display;
  const [aligned, setAligned] = useState(true);
  const [threshold, setThreshold] = useState(-40);
  const [spacing, setSpacing] = useState(1);
  const [span, setSpan] = useState(20);
  const [page, setPage] = useState(0);
  const [chosen, choose] = useState<{ id: string; sample: number } | null>(null);
  const [data, setData] = useState<Result>();
  const [error, setError] = useState('');
  const available = lanes.filter(lane => lane.channels > channel);
  const query = JSON.stringify({ lanes: available.map(l => l.id), channel, geometry,
    threshold_db: threshold, separation_ms: spacing });
  const versions = available.map(l => l.version).join(',');
  useEffect(() => {
    setData(undefined); setError('');
    if (view !== 'arrivals' || !available.length) return;
    const ctrl = new AbortController();
    void json<Result>('/rir/arrivals', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: query, signal: ctrl.signal }).then(result => {
      if (!ctrl.signal.aborted) setData(result);
    }).catch((err: unknown) => { if (!ctrl.signal.aborted) setError(String(err)); });
    return () => ctrl.abort();
  }, [query, versions, view, available.length]);
  const rows: Row[] = [];
  const room = data?.geometry;
  if (room) rows.push({ ...room, name: t('Geometry'), color: '#63b6ff' });
  data?.tracks.forEach((track, i) => {
    const source = available.find(lane => lane.id === track.lane);
    if (source) rows.push({ ...track, name: source.name, source, color: palette[i % palette.length] });
  });
  function label(tap: Tap) {
    if (tap.path === 'Floor' || tap.path === 'Ceiling' || tap.path === 'Direct') return t(tap.path);
    return tap.path ?? ('τ ' + tau(tap.sample));
  }
  const pos = (row: Row, tap: Tap) => ms(tap.sample - (aligned ? row.anchor ?? 0 : 0), row.sr);
  const start = page * span;
  const stop = start + span;
  const id = (row: Row) => row.source?.id ?? 'room';
  const taps = rows.flatMap(row => row.peaks.map(tap => ({ row, tap, time: pos(row, tap) })));
  const visible = taps.filter(p => p.time >= start && p.time < stop);
  const target = visible.find(p => chosen?.id === id(p.row) && chosen.sample === p.tap.sample)
    ?? visible.find(p => p.tap.sample !== p.row.anchor) ?? visible.at(0);
  const cursor = target?.time;
  const floor = Math.min(-60, threshold - 10, ...taps.map(p => 10 * Math.floor((p.tap.db - 1) / 10)));
  const left = (time: number) => (time - start) / span * 100 + '%';
  const style = (color: string) => ({ '--trace': color } as CSSProperties);
  const nearest = (row: Row) => {
    if (cursor === undefined) return;
    const error = (tap: Tap) => Math.abs(pos(row, tap) - cursor);
    return row.peaks.filter(tap => error(tap) <= 0.25).sort((a, b) => error(a) - error(b))[0];
  };
  const last = Math.max(0, ...taps.map(p => p.time));
  const change = (values: Partial<RirDisplay>) => { setPage(0); choose(null); update({ ...display, ...values }); };
  return <section className="arrivals" aria-label={t('RIR comparison')}>
    <div className="arrival-head">
      <strong>VSR</strong><b>RIR</b>
      <div className="arrival-tabs">
        <button aria-pressed={view === 'arrivals'} onClick={() => change({ view: 'arrivals' })}>{t('Arrivals')}</button>
        <button aria-pressed={view === 'stft'} onClick={() => change({ view: 'stft' })}>STFT</button>
      </div>
      <span>{available.length} / {lanes.length} {t('Tracks')}</span>
      <div className="arrival-spacer" />
      <LanguageSwitch initial="en" />
      <button onClick={close}>← {t('Workbench')}</button>
    </div>
    <div className="arrival-controls">
      <label>{t('Channel')} <select value={channel} onChange={e => change({ channel: +e.target.value })}>
        {Array.from({ length: Math.max(1, ...lanes.map(l => l.channels)) }, (_, i) => <option key={i} value={i}>{i + 1}</option>)}
      </select></label>
      {view === 'arrivals' && <>
        <div>{[true, false].map(mode => <button key={String(mode)} aria-pressed={aligned === mode}
          onClick={() => { setAligned(mode); setPage(0); }}>{mode ? t('Align peaks') : t('File time')}</button>)}</div>
        <label>{t('Threshold')} <select value={threshold} onChange={e => { setThreshold(+e.target.value); setPage(0); }}>
          {[-20,-30,-40,-50,-60,-80].map(db => <option key={db} value={db}>{db} dB</option>)}</select></label>
        <label>{t('Min spacing')} <select value={spacing} onChange={e => { setSpacing(+e.target.value); setPage(0); }}>
          {[0.1,0.25,0.5,1,2,5].map(n => <option key={n} value={n}>{n} ms</option>)}</select></label>
        <div><button aria-label={t('Previous')} disabled={!page} onClick={() => setPage(page - 1)}>‹</button>
          <select aria-label={t('Time span')} value={span} onChange={e => { setSpan(+e.target.value); setPage(0); }}>
            {[5,10,20,50,100,250,500,1000].map(n => <option key={n} value={n}>{n} ms</option>)}</select>
          <button aria-label={t('Next')} disabled={last < stop} onClick={() => setPage(page + 1)}>›</button></div>
        <div className="arrival-spacer" />
        <input hidden type="file" accept=".json" ref={upload} onChange={e => {
          const file = e.target.files?.[0];
          if (file) void file.text().then(text => change({ geometry: text })).catch((err: unknown) => setError(String(err)));
          e.target.value = '';
        }} />
        <button onClick={() => upload.current?.click()}>{t('Import geometry')}…</button>
        {geometry !== null && <button aria-label={t('Remove geometry')} onClick={() => change({ geometry: null })}>×</button>}
      </>}
    </div>
    {!available.length ? <p>{t('No audio in this channel')}</p> : view === 'stft'
      ? <RirSpectra lanes={available} channel={channel} /> : error ? <p role="alert">{error}</p> : !data ? <p>{t('Running…')}</p>
      : <>
      <div className="arrival-note">{t('WAV peaks are candidates. Only geometry identifies walls.')}
        <span>{t('Levels relative to each track’s peak across channels')}</span></div>
      <div className="arrival-chart">
        {rows.map(row => {
          const peaks = visible.filter(p => p.row === row);
          const matched = nearest(row);
          return <div className="arrival-row" key={id(row)} style={style(row.color)}>
            <div className="arrival-name"><b title={row.name}>{row.name}</b>
              <small>{row.source ? (row.anchor === null ? t('Silence') : t('Peak') + ' τ ' + row.anchor + ' · ' + ms(row.anchor, row.sr).toFixed(3) + ' ms')
                : t('Direct + first order')}</small>
              <small>{row.source ? row.sr + ' Hz · ' + row.peaks.length + (row.total > row.peaks.length ? ' / ' + row.total : '') + ' ' + t('Candidates')
                : room && 'ρ ' + room.reflection + ' · +' + room.latency_ms.toFixed(3) + ' ms'}</small>
            </div>
            <div className="arrival-grid">
              {[0,-20,-40,-60,-80].filter(db => db >= floor).map(db => <div key={db} className="arrival-db" style={{top: db / floor * 100 + '%'}}><span>{db}</span></div>)}
              {cursor !== undefined && <div className="arrival-cursor" style={{left: left(cursor)}} />}
              {!peaks.length && <span className="arrival-empty">{t('No peaks in this window')}</span>}
              {peaks.map(({tap, time}, i) => {
                const title = label(tap) + ' · ' + time.toFixed(3) + ' ms · ' + tap.db.toFixed(2) + ' dB';
                const nearEdge = time > stop - span * 0.10;
                const adjacent = peaks.at(nearEdge ? i - 1 : i + 1);
                const space = !adjacent || Math.abs(adjacent.time - time) / span > 0.09;
                return <button key={tap.sample} className="arrival-stem" aria-label={title} title={title}
                  aria-pressed={matched === tap} style={{left: left(time), top: tap.db / floor * 100 + '%'}}
                  onClick={() => choose({id: id(row), sample: tap.sample})}>
                  {(space || matched === tap) && <span className={nearEdge ? 'edge' : ''}>{tap.path ? label(tap) : tap.db.toFixed(1)}</span>}
                </button>;
              })}
            </div>
          </div>;
        })}
        <div className="arrival-axis"><span>{aligned ? t('From peak (ms)') : t('File time') + ' (ms)'}</span>
          <div>{Array.from({length: 11}, (_, i) => <small key={i} style={{left: i*10+'%'}}>{start + span * i / 10}</small>)}</div>
        </div>
      </div>
      {target && <div className="arrival-readout"><div><strong>{label(target.tap)} · {target.time.toFixed(3)} ms</strong>
        <span>{t('Nearest candidate within ±0.25 ms')}</span></div>
        <table aria-label={t('Arrival comparison')}><thead><tr><th>{t('Trace')}</th><th>τ</th><th>{t('File time')} (ms)</th>
          <th>Δt (ms)</th><th>{t('Level')} (dB)</th><th>h[τ]</th><th>{t('Difference')} (ms)</th><th></th></tr></thead>
          <tbody>{rows.map(row => {
            const tap = nearest(row);
            const source = row.source;
            return <tr key={id(row)} style={style(row.color)}><th>{row.name}</th>
              {tap ? <><td>{tau(tap.sample)}</td><td>{ms(tap.sample,row.sr).toFixed(3)}</td>
                <td>{ms(tap.sample - (row.anchor ?? 0),row.sr).toFixed(3)}</td><td>{tap.db.toFixed(2)}</td><td>{tap.value?.toPrecision(5) ?? '—'}</td>
                <td>{(pos(row,tap)-target.time).toFixed(3)}</td>
                <td>{source && <button title={t('Inspect sample')} onClick={() => inspect(source, channel, tap.sample)}>I ↗</button>}</td></>
                : <td colSpan={7}>{t('No match')}</td>}
            </tr>;
          })}</tbody>
        </table>
      </div>}
    </>}
  </section>;
}
