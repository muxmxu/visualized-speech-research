import { useText } from '../language';
import { useRef } from 'react';
import type { PointerEvent } from 'react';
import type { Lane, LaneEdit } from '../api/types';
import type { SpectralView } from '../state/spectralViews';
import { tfPoint } from '../state/tfSelection';
import type { Viewport } from '../state/viewport';

export function SpectralBrush({ lane, channel, config, view, diameter, disabled, commit }: {
  lane: Lane; channel: number; config: SpectralView; view: Viewport; diameter: number;
  disabled: boolean; commit: (edit: LaneEdit) => void;
}) {
  const t = useText();
  const cursor = useRef<HTMLDivElement>(null);
  const stroke = useRef<[number, number][]>([]);
  const radius = diameter / 2;
  const point = (event: PointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top] as [number, number];
  };
  const clear = (canvas: HTMLCanvasElement) => {
    stroke.current = [];
    canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
  };
  function draw(event: PointerEvent<HTMLCanvasElement>) {
    const canvas = event.currentTarget;
    const [x, y] = point(event);
    if (cursor.current) cursor.current.style.transform = 'translate(' + (x - radius) + 'px,' + (y - radius) + 'px)';
    if (!canvas.hasPointerCapture(event.pointerId)) return;
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
    const prev = stroke.current.at(-1);
    ctx.beginPath();
    ctx.lineWidth = diameter;
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#070814cc';
    ctx.moveTo(prev ? prev[0] : x, prev ? prev[1] : y);
    ctx.lineTo(x,y);
    ctx.stroke();
    stroke.current.push([x,y]);
  }
  function finish(event: PointerEvent<HTMLCanvasElement>) {
    const canvas = event.currentTarget;
    if (!canvas.hasPointerCapture(event.pointerId)) return;
    draw(event);
    const { width, height } = canvas;
    const { f_lo, f_hi, n_fft, win_length, window, window_param, yscale } = config;
    const points = stroke.current.map(([x,y]) => tfPoint(x,y,width,height,view,config));
    clear(canvas);
    const radius_s = Math.max(radius * view.secondsPerPx, Math.floor(win_length / 4) / lane.sr);
    const radius_y = radius * (yscale === 'linear' ? f_hi - f_lo : Math.log(f_hi / f_lo)) / height;
    const t0 = Math.max(lane.offset, points.reduce((v,p) => Math.min(v,p[0]), Infinity) - radius_s);
    const t1 = Math.min(lane.offset + lane.samples / lane.sr, points.reduce((v,p) => Math.max(v,p[0]), -Infinity) + radius_s);
    if (t1 > t0) commit({ op: 'spectral_attenuate', channel, t0, t1, params: {
      f_lo, f_hi, n_fft, win_length, window, window_param, gain_db: '-inf',
      brush: { points, radius_s, radius_y, scale: yscale },
    } });
  }
  return <div className="brush-surface">
    <canvas aria-label={t('Spectral eraser')} onPointerDown={event => {
      if (disabled || event.button !== 0 || !event.isPrimary) return;
      event.stopPropagation();
      const canvas = event.currentTarget;
      canvas.width = canvas.clientWidth; canvas.height = canvas.clientHeight;
      canvas.setPointerCapture(event.pointerId); draw(event);
    }} onPointerMove={draw} onPointerUp={finish} onPointerCancel={event => clear(event.currentTarget)} />
    <div ref={cursor} style={{ width: diameter, height: diameter }} />
  </div>;
}
