import { decodeFrame, type FrameArray } from '../api/frame';
import { body, request } from '../api/client';

export type Pair = [number, number];
export type Interval = Pair | null;
// Shared catalog entries add `node`, `url` for another node's pack, or `error` for an unreachable node.
export type PackChoice = { root: string; name: string; scene?: number; condition?: number; node?: string; url?: string; error?: string };
export type Condition = { id: string; label: string; note: string; description: string; facts: unknown };
export type Scene = { dir: string; sample_id: string; r: number | string | null; speakers: unknown; info: string };
export type Pack = {
  config: {
    title: string; question: string; context: string; common: string; caption: string;
    format: string; selection: string; provenance: string; conditions: Condition[];
    comparisons: { title: string; body: string }[]; sections: { title: string; items: string[] }[];
  };
  scenes: Scene[]; arms: unknown; base_hash: string | null; extra: Record<string, unknown>;
};
type Source = { sr: number; file: string; sha256: string | null; source: unknown; extra: Record<string, unknown> };
export type Track = Source & { pcm: Float32Array; peaks: Float32Array; frames: number; channels: number; duration: number };
export type Spectra = { high: number; grids: Record<string, FrameArray> };

async function readFrame(kind: string, path: string, scene: number, signal: AbortSignal) {
  const response = await request('/listening/' + kind, { ...body({ path, scene }), signal });
  return decodeFrame(await response.arrayBuffer());
}

export async function loadScene(path: string, scene: number, signal: AbortSignal): Promise<Track[]> {
  const { header, arrays } = await readFrame('scene', path, scene, signal);
  const data = arrays as Record<string, FrameArray>;
  return (header.tracks as Source[]).map((info, i) => {
    const { shape: [channels, frames], data: pcm } = data['audio' + i];
    return { ...info, channels, frames, duration: frames / info.sr, pcm: toFloat(pcm as Int16Array), peaks: data['peaks' + i].data as Float32Array };
  });
}

export function toFloat(pcm: Int16Array): Float32Array {
  return Float32Array.from(pcm, value => value / 32768);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Row keys of the condition fact table, in first-seen order.
export function factKeys(conditions: { facts: unknown }[]): string[] {
  return [...new Set(conditions.flatMap(c => isRecord(c.facts) ? Object.keys(c.facts) : []))];
}

// Channel and frequency under a pointer; `y` runs from 0 (top) to 1 over the stacked channel images.
export function probe(y: number, channels: number, range: Pair): { channel: string; hz: number } {
  const index = Math.min(channels - 1, Math.floor(y * channels));
  return {
    channel: channels === 1 ? 'Mono' : index ? 'R' : 'L',
    hz: range[1] - (y * channels - index) * (range[1] - range[0]),
  };
}

export async function loadSpectra(path: string, scene: number, signal: AbortSignal): Promise<Spectra> {
  const { header, arrays } = await readFrame('spectra', path, scene, signal);
  return { high: header.high as number, grids: arrays as Record<string, FrameArray> };
}

export function limitSelection(region: Interval, duration: number): Interval {
  return region && region[0] < duration ? [region[0], Math.min(duration, region[1])] : null;
}

export function choosePair(pair: Pair, slot: number, next: number): Pair {
  if (next === pair[1 - slot]) return [pair[1], pair[0]];
  return slot === 0 ? [next, pair[1]] : [pair[0], next];
}

export function zoomRange(range: Pair, extent: number, factor: number, anchor = 0.5): Pair {
  const span = range[1] - range[0];
  const size = Math.min(extent, Math.max(extent / 1024, span * factor));
  const start = Math.max(0, Math.min(extent - size, range[0] + (span - size) * anchor));
  return [start, start + size];
}

export function moveRange(range: Pair, extent: number, amount: number): Pair {
  const shift = Math.max(-range[0], Math.min(extent - range[1], amount));
  return [range[0] + shift, range[1] + shift];
}
