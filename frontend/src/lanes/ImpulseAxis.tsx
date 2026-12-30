import { useText } from '../language';

type Props = { start: number; span: number; width: number; sr: number; samples: number; marker?: number };

// Both rows use the same integer sample positions, including when the viewport
// starts between samples. Times are local to this lane, independent of Offset.
export function ImpulseAxis({ start, span, width, sr, samples, marker }: Props) {
  const t = useText();
  if (width <= 0) return null;
  const first = Math.max(0, Math.ceil(start * sr - 1e-7));
  const last = Math.min(samples - 1, Math.floor((start + span) * sr + 1e-7));
  const x = (index: number) => (index / sr - start) / span * width;
  const spacing = Math.max(78, String(Math.round(samples / sr * 1000)).length * 7 + 60);
  const labelLeft = (index: number) => Math.max(0, Math.min(x(index) - spacing / 2, width - spacing));
  const minimum = Math.max(1, span * sr * spacing / width);
  const power = 10 ** Math.floor(Math.log10(minimum));
  const step = power * (minimum <= power ? 1 : minimum <= 2 * power ? 2 : minimum <= 5 * power ? 5 : 10);
  const marked = marker !== undefined && marker >= first && marker <= last ? marker : undefined;
  const ticks: number[] = [];
  for (let n = Math.ceil(first / step) * step; n <= last; n += step) {
    if (marked !== undefined && Math.abs(labelLeft(n) - labelLeft(marked)) < spacing) continue;
    if (ticks.length && labelLeft(n) - labelLeft(ticks[ticks.length - 1]) < spacing) continue;
    ticks.push(n);
  }
  if (marked !== undefined) ticks.push(marked);
  if (!ticks.length && first <= last) ticks.push(Math.round((first + last) / 2));
  return <div className="impulse-axis" aria-label={t('Sample index and delay in milliseconds')}>
    {ticks.sort((a, b) => a - b).map(n => <div key={n} data-sample={n} className={n === marked ? 'at-sample' : ''}
      style={{ left: `${x(n) / width * 100}%` }}>
      <div style={{ left: labelLeft(n) - x(n), width: spacing }}>
        <span>τ {n}</span><span>{(n / sr * 1000).toFixed(3)} ms</span>
      </div>
    </div>)}
  </div>;
}
