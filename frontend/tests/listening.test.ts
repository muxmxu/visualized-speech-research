import { expect, test, vi } from 'vitest';
import { factKeys, probe, toFloat } from '../src/listening/model';

// The API client reads browser globals when imported; these helpers do not use it.
vi.mock('../src/api/client', () => ({}));

test('converts PCM16 to float without loss', () => {
  expect(Array.from(toFloat(new Int16Array([-32768, 0, 16384, 32767])))).toEqual([-1, 0, 0.5, 32767 / 32768]);
});

test('collects fact rows in first-seen order and ignores non-object facts', () => {
  const facts = [{ model: 'a', steps: 1 }, ['text'], null, { loss: 'x', model: 'b' }];
  expect(factKeys(facts.map(value => ({ facts: value })))).toEqual(['model', 'steps', 'loss']);
});

test('reads channel and frequency from stacked spectrum images', () => {
  expect(probe(0, 2, [0, 8000])).toEqual({ channel: 'L', hz: 8000 });
  expect(probe(0.75, 2, [1000, 5000])).toEqual({ channel: 'R', hz: 3000 });
  expect(probe(1, 2, [0, 8000])).toEqual({ channel: 'R', hz: 0 });
  expect(probe(0.25, 1, [0, 8000])).toEqual({ channel: 'Mono', hz: 6000 });
});
