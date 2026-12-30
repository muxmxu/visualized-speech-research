import { describe, expect, it, vi } from 'vitest';
import type { Viewport } from '../src/state/viewport';
import { drawWaveform, impulseLevel, waveformUpdates } from '../src/render/waveform';

describe('waveform display', () => {
  it('draws sample points only when samples are at least six pixels apart', () => {
    const arc = vi.fn();
    const ctx = { beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(), arc, fill: vi.fn() } as unknown as CanvasRenderingContext2D;
    const frame = { dtype: 'f32' as const, shape: [1, 2], data: new Float32Array([0, 1]) };
    drawWaveform(ctx, frame, { first_sample: 0 }, { t0: 0, secondsPerPx: 1 / 60 }, 100, 100, 10, 0);
    expect(arc).toHaveBeenCalledTimes(2);
    arc.mockClear();
    drawWaveform(ctx, frame, { first_sample: 0 }, { t0: 0, secondsPerPx: 1 / 50 }, 100, 100, 10, 0);
    expect(arc).not.toHaveBeenCalled();
  });
});

it('maps both channels to the same dB reference and leaves silence at the floor', () => {
  expect(impulseLevel(0, 0)).toBe(-Infinity);
  expect(impulseLevel(-0.05, 0.5)).toBeCloseTo(-20, 6);
  const fillRect = vi.fn<(x: number, y: number, width: number, height: number) => void>();
  const ctx = { fillRect } as unknown as CanvasRenderingContext2D;
  const frame = { dtype: 'f32' as const, shape: [2, 2], data: new Float32Array([0.5, 0, -0.005, 0]) };
  drawWaveform(ctx, frame, { first_sample: 0 }, { t0: 0, secondsPerPx: 1 / 8 }, 100, 200, 8, 0, true, 0.5);
  const bars = fillRect.mock.calls.filter(([, , width]) => width === 1);
  expect(bars).toHaveLength(2);
  expect(bars[0][1]).toBeCloseTo(5, 5);
  expect(bars[1][1]).toBeCloseTo(150, 5);
});

it('draws raw samples as stems that start on the zero line, with a dot on each when they are at least six pixels apart', () => {
  const moveTo = vi.fn<(x: number, y: number) => void>();
  const lineTo = vi.fn<(x: number, y: number) => void>();
  const arc = vi.fn<(x: number, y: number, radius: number, start: number, end: number) => void>();
  const fillRect = vi.fn<(x: number, y: number, width: number, height: number) => void>();
  const ctx = { beginPath: vi.fn(), moveTo, lineTo, stroke: vi.fn(), arc, fill: vi.fn(), fillRect } as unknown as CanvasRenderingContext2D;
  const frame = { dtype: 'f32' as const, shape: [1, 3], data: new Float32Array([0.5, 0, -0.25]) };
  // 8 samples per second at 1/64 s per pixel is 8 px per sample; in a 100 px plot the zero line is at 50 and a unit is 45 px.
  drawWaveform(ctx, frame, { first_sample: 0 }, { t0: 0, secondsPerPx: 1 / 64 }, 100, 100, 8, 0, true);
  expect(moveTo.mock.calls).toEqual([[0, 50], [8, 50], [16, 50]]);
  expect(lineTo.mock.calls).toEqual([[0, 27.5], [8, 50], [16, 61.25]]);
  expect(arc.mock.calls.map(([x, y]) => [x, y])).toEqual([[0, 27.5], [8, 50], [16, 61.25]]);
  expect(fillRect).toHaveBeenCalledWith(0, 50, 100, 1);
});

it('draws pooled columns from the zero line to their extremes', () => {
  const fillRect = vi.fn<(x: number, y: number, width: number, height: number) => void>();
  const ctx = { fillRect } as unknown as CanvasRenderingContext2D;
  // Two columns of min, max and rms: the first above the zero line, the second below it.
  const frame = { dtype: 'f32' as const, shape: [1, 3, 2], data: new Float32Array([0.25, -0.5, 0.75, -0.25, 0.5, 0.375]) };
  drawWaveform(ctx, frame, { t0: 0, t1: 2 }, { t0: 0, secondsPerPx: 0.1 }, 100, 100, 10, 0, true);
  // The zero line spans the plot; every other rectangle is a column, as its top and bottom edge.
  const columns = fillRect.mock.calls.filter(([, , width]) => width < 100).map(([, y, , height]) => [y, y + height]);
  expect(columns).toEqual([[16.25, 50], [50, 72.5]]);
});

it('redraws cached data immediately and requests after a quiet 60 ms', async () => {
  vi.useFakeTimers();
  const { waveformUpdates } = await import('../src/render/waveform');
  const draw = vi.fn();
  const request = vi.fn<(view: Viewport) => void>();
  const updates = waveformUpdates(draw, request);
  updates.change({ t0: 1, secondsPerPx: 0.1 });
  expect(draw).toHaveBeenLastCalledWith({ t0: 1, secondsPerPx: 0.1 });
  vi.advanceTimersByTime(59);
  expect(request).not.toHaveBeenCalled();
  updates.change({ t0: 2, secondsPerPx: 0.1 });
  expect(draw).toHaveBeenLastCalledWith({ t0: 2, secondsPerPx: 0.1 });
  vi.advanceTimersByTime(60);
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenLastCalledWith({ t0: 2, secondsPerPx: 0.1 });
  updates.dispose();
  vi.useRealTimers();
});

it('issues requests at least every 150 ms during continuous changes', async () => {
  vi.useFakeTimers();
  const { waveformUpdates } = await import('../src/render/waveform');
  const request = vi.fn<(view: Viewport) => void>();
  const updates = waveformUpdates(vi.fn(), request);
  for (let time = 0; time <= 300; time += 30) {
    updates.change({ t0: time, secondsPerPx: 1 });
    vi.advanceTimersByTime(30);
  }
  expect(request.mock.calls.map(call => call[0].t0)).toEqual([120, 270]);
  vi.advanceTimersByTime(60);
  expect(request.mock.calls.map(call => call[0].t0)).toEqual([120, 270, 300]);
  updates.dispose();
  vi.useRealTimers();
});

it('maps the same cached waveform to the changed viewport', () => {
  const fillRect = vi.fn();
  const ctx = { fillRect } as unknown as CanvasRenderingContext2D;
  const frame = { dtype: 'f32' as const, shape: [1, 3, 1], data: new Float32Array([-1, 1, 0.5]) };
  drawWaveform(ctx, frame, { t0: 1, t1: 2 }, { t0: 0, secondsPerPx: 0.1 }, 100, 100, 10, 0);
  expect(fillRect.mock.calls[0][0]).toBe(10);
  fillRect.mockClear();
  drawWaveform(ctx, frame, { t0: 1, t1: 2 }, { t0: 0.5, secondsPerPx: 0.05 }, 100, 100, 10, 0);
  expect(fillRect.mock.calls[0][0]).toBe(10);
  expect(fillRect.mock.calls[0][2]).toBe(20);
});

 it('measures the continuous-interaction deadline from the last request', () => {
  vi.useFakeTimers();
  const times: number[] = [];
  const updates = waveformUpdates(vi.fn(), () => { times.push(Date.now()); });
  for (let i = 0; i < 12; i++) {
    updates.change({ t0: i, secondsPerPx: 1 });
    vi.advanceTimersByTime(40);
  }
  expect(times.length).toBeGreaterThanOrEqual(3);
  expect(times[1] - times[0]).toBeLessThanOrEqual(150);
  expect(times[2] - times[1]).toBeLessThanOrEqual(150);
  updates.dispose();
  vi.useRealTimers();
});
