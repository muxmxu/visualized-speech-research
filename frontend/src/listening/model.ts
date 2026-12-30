import { decodeFrame, type FrameArray } from '../api/frame';
import { body, request } from '../api/client';

export type Pair = [number, number];
export type Interval = Pair | null;
export type PackChoice = { root: string; name: string; scene?: number; condition?: number };
export type Condition = { id: string; label: string; note: string; description: string; facts: unknown };
export type Scene = { dir: string; sample_id: string; r: number | string | null; speakers: unknown; info: string };
export type Pack = {
  config: {
    title: string; question: string; context: string; common: string; caption: string;
    format: string; selection: string; provenance: string; conditions: Condition[];
    comparisons: { title: string; body: string }[]; sections: { title: string; items: string[] }[];
  };
  scenes: Scene[]; arms: unknown; base_hash: string | null;
};
type Source = { sr: number; file: string; sha256: string | null; source: unknown };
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
    return { ...info, channels, frames, duration: frames / info.sr, pcm: pcm as Float32Array, peaks: data['peaks' + i].data as Float32Array };
  });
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
