import { useLanguage, useText } from '../language';
import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import type { FrameArray } from '../api/frame';
import { colorLut } from '../render/colormap';
import { moveRange, zoomRange, type Interval, type Pair, type Track } from './model';

const palette = colorLut('magma');
export const gradient = 'linear-gradient(to right,' + Array.from({length: 32}, (_, i) => {
  const k = Math.round(i * 255 / 31) * 4;
  return 'rgb(' + palette.slice(k, k + 3).join(',') + ')';
}).join(',') + ')';

export function Wave({ track, color }: { track: Track; color: string }) {
  const t = useText('zh');
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const el = canvas.current as HTMLCanvasElement;
    const ctx = el.getContext('2d') as CanvasRenderingContext2D;
    const peaks = track.peaks;
    el.width = peaks.length; el.height = 100;
    ctx.fillStyle = color;
    peaks.forEach((peak, x) => ctx.fillRect(x, 50 - peak * 48, 1, Math.max(1, peak * 96)));
  }, [track, color]);
  return <canvas ref={canvas} aria-label={t('Waveform')}/>;
}

export function Axis({ range }: { range: Pair }) {
  return <div className="lr-axis">{Array.from({length: 6}, (_, i) =>
    <span key={i}>{(range[0] + i * (range[1] - range[0]) / 5).toFixed(3)}{i === 5 ? ' s' : ''}</span>)}</div>;
}

export function Plot({ range, position, region, hover, onHover, choose, pan, zoom, children, label }: {
  range: Pair; position: number; region: Interval; hover: number | null;
  onHover: (t: number | null, y: number) => void; choose: (seconds: number, end?: number) => void;
  pan?: (dx: number, dy: number) => void; zoom?: (frequency: boolean, factor: number, anchor: number) => void;
  children: ReactNode; label: string;
}) {
  const element = useRef<HTMLDivElement>(null);
  // React registers wheel listeners as passive, so preventDefault needs a native one.
  useEffect(() => {
    if (!zoom) return;
    const el = element.current as HTMLDivElement;
    const wheel = (e: WheelEvent) => {
      const time = e.ctrlKey || e.metaKey;
      if (!time && !e.shiftKey) return;
      e.preventDefault();
      const box = el.getBoundingClientRect();
      // Browsers turn Shift+wheel into a horizontal delta.
      zoom(!time, Math.exp((e.deltaY || e.deltaX) * 0.003), (e.clientX - box.left) / box.width);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  });
  const start = useRef<{ x: number; y: number; time: number; moving: boolean } | null>(null);
  const span = range[1] - range[0];
  const left = (t: number) => (t - range[0]) / span * 100 + '%';
  const time = (el: HTMLDivElement, x: number) => {
    const box = el.getBoundingClientRect();
    return range[0] + span * Math.max(0, Math.min(1, (x - box.left) / box.width));
  };
  return <div ref={element} className="lr-plot" aria-label={label} onPointerDown={e => {
    if (e.button !== 0 || !e.isPrimary) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = { x: e.clientX, y: e.clientY, time: time(e.currentTarget,e.clientX), moving: !!pan && e.shiftKey };
  }} onPointerMove={e => {
    const s = start.current;
    if (s?.moving && pan) {
      pan((s.x - e.clientX) / e.currentTarget.clientWidth, (e.clientY - s.y) / e.currentTarget.clientHeight);
      s.x = e.clientX; s.y = e.clientY;
    } else {
      const t = time(e.currentTarget,e.clientX);
      const bounds = e.currentTarget.getBoundingClientRect();
      onHover(t, Math.max(0, Math.min(1, (e.clientY - bounds.top) / bounds.height)));
      if (s) {
        const box = e.currentTarget.querySelector<HTMLElement>('.lr-drag') as HTMLElement;
        box.style.left = left(Math.min(t,s.time));
        box.style.width = left(range[0]+Math.abs(t-s.time));
      }
    }
  }} onPointerLeave={() => onHover(null, 0)} onPointerCancel={e => {
    start.current = null;
    (e.currentTarget.querySelector('.lr-drag') as HTMLElement).style.width = '0';
  }} onPointerUp={e => {
    const s = start.current; start.current = null;
    (e.currentTarget.querySelector('.lr-drag') as HTMLElement).style.width = '0';
    if (!s || s.moving) return;
    const t = time(e.currentTarget,e.clientX);
    if (Math.abs(e.clientX - s.x) < 4) choose(t);
    else choose(Math.min(t,s.time), Math.max(t,s.time));
  }}>
    {children}
    {region && <i className="lr-region" style={{ left:left(region[0]), width: (region[1]-region[0]) / span * 100 + '%' }} />}
    <i className="lr-drag" />
    {hover !== null && <i className="lr-guide" style={{left:left(hover)}} />}
    <i className="lr-cursor" style={{left:left(position)}} />
  </div>;
}

function ChannelImage({ frame, channel, track, time, frequency }: {
  frame: FrameArray; channel: number; track: Track; time: Pair; frequency: Pair;
}) {
  const image = useMemo(() => {
    const [, bins, cols] = frame.shape;
    const surface = document.createElement('canvas');
    surface.width = cols; surface.height = bins;
    const ctx = surface.getContext('2d') as CanvasRenderingContext2D;
    const pixels = ctx.createImageData(cols,bins);
    const colors = new Uint32Array(palette.buffer);
    const output = new Uint32Array(pixels.data.buffer);
    for (let i = 0; i < output.length; i++) output[i] = colors[frame.data[channel * output.length + i]];
    ctx.putImageData(pixels,0,0);
    return surface;
  }, [channel,frame]);
  const fft = (image.height - 1) * 2;
  const dt = fft / 4 / track.sr, df = track.sr / fft;
  const sx = 100 / (time[1]-time[0]), sy = 100 / (frequency[1]-frequency[0]);
  const target = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const el = target.current as HTMLCanvasElement;
    el.width = image.width; el.height = image.height;
    (el.getContext('2d') as CanvasRenderingContext2D).drawImage(image,0,0);
  }, [image]);
  return <div className="lr-channel" style={{clipPath:'inset(0 '+Math.max(0,(time[1]-track.duration)*sx)+'% 0 0)'}}>
    <canvas ref={target} aria-label={track.channels === 1 ? 'Mono' : channel ? 'R' : 'L'} style={{
      left:(-dt/2-time[0])*sx+'%', bottom:(-df/2-frequency[0])*sy+'%',
      width:image.width*dt*sx+'%', height:image.height*df*sy+'%',
    }}/>
  </div>;
}

export function Spectrogram({ frame, track, time, frequency }: {
  frame: FrameArray; track: Track; time: Pair; frequency: Pair;
}) {
  return <div className="lr-channels">{Array.from({length:track.channels}, (_, c) =>
    <ChannelImage key={c} frame={frame} track={track} channel={c} time={time} frequency={frequency}/>)}</div>;
}

export function Scale({ label, extent, range, change, anchor }: {
  label: string; extent: number; range: Pair; change:(v: Pair) => void; anchor?: number;
}) {
  const t = useText('zh');
  const prefix = useLanguage() === 'en' ? label + ' ' : label;
  const span = range[1]-range[0];
  return <div className="lr-scale">
    {label}
    <button aria-label={prefix+t('Zoom out')} disabled={span >= extent} onClick={() => change(zoomRange(range,extent,2,anchor))}>−</button>
    <input type="range" aria-label={prefix+t('Pan')} min={0} max={Math.max(0,extent-span)} step="any" disabled={span>=extent}
      value={range[0]} onChange={e => change(moveRange(range, extent, e.target.valueAsNumber-range[0]))}/>
    <button aria-label={prefix+t('Zoom in')} disabled={span <= extent/1024} onClick={() => change(zoomRange(range,extent,.5,anchor))}>+</button>
  </div>;
}
