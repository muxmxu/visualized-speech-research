import type { Locator } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { decodeFrame } from '../../src/api/frame';
import { test, expect } from './fixtures';

const sr = 48000;
const length = 8192;
const pulses = [[240, 0.5], [480, -0.75], [840, 0.125]] as const;

function impulseResponse(points: readonly (readonly [number, number])[] = pulses) {
  const bytes = Buffer.alloc(44 + 4 * length);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(3, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(sr, 24); bytes.writeUInt32LE(4 * sr, 28); bytes.writeUInt16LE(4, 32); bytes.writeUInt16LE(32, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(4 * length, 40);
  for (const [sample, coefficient] of points) bytes.writeFloatLE(coefficient, 44 + 4 * sample);
  return bytes;
}

test('inspects signed impulse response arrivals without changing decay analysis', async ({ page, server }) => {
  await writeFile(join(server.home, 'three-arrivals.wav'), impulseResponse());
  await page.setViewportSize({ width: 1460, height: 1100 });
  await page.goto(`${server.url}/?token=${server.token}`);
  await expect(page.getByLabel('Directory')).not.toHaveValue('~');
  await page.getByLabel('Directory').fill(server.home);
  await page.getByTitle('Browse').click();
  await page.getByRole('button', { name: '♪ three-arrivals.wav' }).dblclick();
  await expect(page.locator('.lane')).toHaveCount(1);

  const sash = page.locator('.dv-sash').filter({ visible: true });
  const boxes = await sash.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON() as DOMRect));
  const horizontal = boxes.find(bounds => bounds.width > bounds.height);
  expect(horizontal).toBeDefined();
  const { x, y, width, height } = horizontal as DOMRect;
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x + width / 2, 280, { steps: 5 });
  await page.mouse.up();

  await page.getByTitle('RIR', { exact: true }).click();
  const analysis = page.waitForResponse(response => response.url().endsWith('/api/rir/analyze')
    && (response.request().postDataJSON() as { use_lundeby: boolean }).use_lundeby === false && response.ok());
  await page.getByLabel('Lundeby').uncheck();
  await analysis;

  const arrivals = page.getByRole('table', { name: 'Arrival markers' });
  const cells = (label: string) => arrivals.getByRole('row').filter({ has: page.getByRole('rowheader', { name: label, exact: true }) }).getByRole('cell');
  await expect(cells('Direct')).toHaveText(['240', '5.000', '+0.5', '0.000']);
  const plot = page.getByLabel('Signed coefficient plot');
  const canvas = plot.locator('canvas');
  const metrics = page.getByRole('table', { name: 'RIR metrics' });
  const metricCell = async (label: string) => {
    const headers = (await metrics.getByRole('columnheader').allTextContents()).map(text => text.trim());
    const index = headers.indexOf(label);
    expect(index).toBeGreaterThan(0);
    return metrics.getByRole('row').filter({ has: page.getByRole('rowheader', { name: 'Broadband', exact: true }) })
      .getByRole('cell').nth(index - 1);
  };
  const c50 = await metricCell('C50 (dB)');
  const t20 = await metricCell('T20 (s)');
  await expect(c50).toHaveText(/—\s*No late energy after 50 ms/);
  await expect(t20).not.toBeEmpty();
  const metricsBefore = [await c50.innerText(), await t20.innerText()];
  const decay = page.getByRole('group', { name: 'Broadband envelope, EDC and fits', exact: true });
  await expect(decay.locator('canvas')).toBeVisible();
  await expect(decay.getByText('EDC', { exact: true })).toBeVisible();
  const edcPixels = () => decay.locator('canvas').evaluate(element => (element as HTMLCanvasElement).toDataURL());
  const edcBefore = await edcPixels();
  const analysisRequests: string[] = [];
  page.on('request', request => {
    if (request.url().endsWith('/api/rir/analyze')) analysisRequests.push(request.url());
  });

  await expect(page.getByText('Min/max overview', { exact: true })).toBeVisible();
  const bounds = await canvas.boundingBox();
  expect(bounds).not.toBeNull();
  const box = bounds as NonNullable<typeof bounds>;
  const anchor = Math.round(box.x + box.width * 470 / length);
  const zoomFactor = 1 / 16;
  const visibleStart = (anchor - box.x) / box.width * length * (1 - zoomFactor);
  const visibleLength = length * zoomFactor;
  const rawResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/waveform') && url.searchParams.get('channel') === '0'
      && Number(url.searchParams.get('t1')) - Number(url.searchParams.get('t0')) < 0.03
      && response.ok();
  });
  await plot.dispatchEvent('wheel', {
    ctrlKey: true, deltaY: Math.log(zoomFactor) / 0.002, clientX: anchor, cancelable: true,
  });
  const { header } = decodeFrame(Uint8Array.from(await (await rawResponse).body()).buffer);
  expect(header.first_sample).toBe(Math.round(visibleStart));
  await expect(page.getByText('Raw samples', { exact: true })).toBeVisible();
  async function clickSample(sample: number) {
    await canvas.scrollIntoViewIfNeeded();
    const location = await canvas.boundingBox();
    expect(location).not.toBeNull();
    const { x, y, width, height } = location as NonNullable<typeof location>;
    await page.mouse.click(x + (sample - visibleStart) / visibleLength * width, y + height / 2);
  }
  await clickSample(480);
  await clickSample(840);
  await expect(cells('Arrival 1')).toHaveText(['480', '10.000', '−0.75', '5.000']);
  await expect(cells('Arrival 2')).toHaveText(['840', '17.500', '+0.125', '12.500']);

  await page.getByRole('button', { name: 'Set direct reference' }).click();
  await clickSample(480);
  await expect(cells('Direct')).toHaveText(['480', '10.000', '−0.75', '0.000']);
  await expect(cells('Arrival 1')).toHaveText(['840', '17.500', '+0.125', '7.500']);
  await expect(cells('Arrival 2')).toHaveCount(0);
  expect([await c50.innerText(), await t20.innerText()]).toEqual(metricsBefore);
  expect(await edcPixels()).toBe(edcBefore);
  expect(analysisRequests).toEqual([]);
  await page.screenshot({ path: 'test-results/screens/M7-rir.png' });
});

// The columns of the canvas row at `fraction` of its height whose green channel is high, in CSS px from the middle of the canvas.
// A stem or a dot is lit; the plot background and the zero line are not.
const litFromMiddle = (canvas: Locator, fraction: number) => canvas.evaluate((element: HTMLCanvasElement, at: number) => {
  const scale = element.width / element.getBoundingClientRect().width;
  const row = (element.getContext('2d') as CanvasRenderingContext2D).getImageData(0, Math.round(at * element.height), element.width, 1).data;
  return Array.from({ length: element.width }, (_, x) => x).filter(x => row[4 * x + 1] > 60).map(x => (x - element.width / 2) / scale);
}, fraction);

// On the row halfway between the zero line and the pulse only the stem in the middle is lit: no line runs from it to the neighbouring samples.
const expectStem = (canvas: Locator, fraction: number) => expect.poll(async () => {
  const lit = await litFromMiddle(canvas, fraction);
  const stray = lit.filter(offset => Math.abs(offset) > 2);
  return lit.length === 0 ? 'nothing is lit' : stray.length ? `lit away from the stem: ${stray.map(offset => Math.round(offset)).join(', ')} px` : 'stem';
}).toBe('stem');

test('the RIR plot and the Impulse mode draw each sample as a stem from the zero line', async ({ page, server }) => {
  const file = join(server.home, 'pulses.wav');
  await writeFile(file, impulseResponse([[length / 2, 0.5], [4336, -0.75], [4696, 0.125]]));
  await page.goto(`${server.url}/?token=${server.token}#dir=${encodeURIComponent(server.home)}`);
  await page.getByRole('button', { name: '♪ pulses.wav' }).dblclick();
  await expect(page.getByLabel('Waveform pulses.wav')).toBeVisible();

  // The coefficient plot of the RIR panel, zoomed 256 times around its middle: 32 samples across, about 20 px each.
  // Its zero line is at half the height and +1 at 0.5 - 1 / 2.2 of it, so the row of amplitude 0.25 is halfway up the stem.
  await page.getByTitle('RIR', { exact: true }).click();
  const zoomIn = page.getByRole('button', { name: 'Zoom in on arrival samples' });
  for (let i = 0; i < 8; i++) await zoomIn.click();
  await expect(page.getByText('Raw samples', { exact: true })).toBeVisible();
  await expectStem(page.getByLabel('Signed coefficient plot').locator('canvas'), 0.5 - 0.25 / 2.2);

  // The lane shows the samples as a line in W; switching to I redraws them as stems. Its zero line is at half the height
  // and one unit is 0.45 of it.
  const modes = page.locator('.lane .view-modes');
  await modes.getByRole('button', { name: 'W', exact: true }).click();
  const samples = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/waveform') && !url.searchParams.has('channel') && Number(url.searchParams.get('t1')) - Number(url.searchParams.get('t0')) < 0.01 && response.ok();
  });
  await page.keyboard.press('0');
  for (let i = 0; i < 8; i++) await page.keyboard.press('=');
  await samples;
  await modes.getByRole('button', { name: 'I', exact: true }).click();
  await page.getByRole('button', { name: 'h[τ]', exact: true }).click();
  await expectStem(page.getByLabel('Waveform pulses.wav'), 0.5 - 0.25 * 0.45);
});

test('impulse detail opens at the direct arrival with sample and delay ticks and restores the waveform span', async ({ page, server }) => {
  const file = join(server.home, 'early.wav');
  await writeFile(file, impulseResponse());
  await page.goto(`${server.url}/?token=${server.token}#dir=${encodeURIComponent(server.home)}`);
  await page.getByRole('button', { name: '♪ early.wav' }).dblclick();
  const modes = page.locator('.view-modes');
  await modes.getByText('W', { exact: true }).click();
  await page.keyboard.press('0');
  const extent = page.locator('.overview-box');
  await expect.poll(() => extent.evaluate((e: HTMLElement) => parseFloat(e.style.width))).toBeCloseTo(100, 2);
  const original = await page.locator('.timeline span').allTextContents();
  await modes.getByText('I', { exact: true }).click();
  const axis = page.locator('.wave .impulse-axis');
  const sample = axis.getByText('τ 240', { exact: true });
  await expect(sample).toBeVisible();
  await expect(axis.getByText('5.000 ms', { exact: true })).toBeVisible();
  // Read the displayed bounds directly. CSS serializes the overview percentage with six significant digits.
  const extentMs = async () => {
    const bounds = (await page.locator('.timeline span').allTextContents()).map(parseFloat);
    return bounds[bounds.length - 1] - bounds[0];
  };
  await expect(page.locator('.timeline span')).toHaveText(['4.000 ms', '4.400 ms', '4.800 ms', '5.200 ms', '5.600 ms', '6.000 ms']);
  await expect.poll(extentMs).toBeLessThanOrEqual(2);
  await sample.click();
  await expect(axis.locator('.at-sample')).toContainText('τ 240');
  await expect(axis.locator('.at-sample')).toContainText('5.000 ms');
  await expect(page.locator('.impulse-reading')).toContainText('−3.52 dB');
  await expect(page.locator('.impulse-reading')).toContainText('0.5');
  for (let i = 0; i < 6; i++) await page.keyboard.press('-');
  await expect.poll(extentMs).toBeCloseTo(20, 2);
  await page.locator('.wave').dispatchEvent('wheel', { ctrlKey: true, deltaY: 5000, clientX: 500 });
  await expect.poll(extentMs).toBeCloseTo(20, 2);
  await expect(page.locator('.impulse-reading')).toContainText('−3.52 dB');
  const readout = await page.locator('.impulse-reading').boundingBox();
  const graph = await page.getByLabel('Waveform early.wav').boundingBox();
  if (!readout || !graph) throw new Error('Missing impulse readout or canvas');
  expect(readout.y + readout.height).toBeLessThanOrEqual(graph.y);
  await page.getByTitle('RIR', { exact: true }).click();
  const delay = page.locator('.rir-axis-grid .impulse-axis');
  await expect(delay.getByText('τ 240', { exact: true })).toBeVisible();
  await expect(delay.getByText('5.000 ms', { exact: true })).toBeVisible();
  await modes.getByText('W', { exact: true }).click();
  await expect(axis).toHaveCount(0);
  await expect(page.locator('.timeline span')).toHaveText(original);
});

test('compares RIR candidates in peak and file time and inspects the original tap', async ({ page, server }) => {
  const paths = ['reference.wav','prediction.wav','silence.wav'].map(name => join(server.home, name));
  await writeFile(paths[0], impulseResponse([[240, 1], [480, -0.5]]));
  await writeFile(paths[1], impulseResponse([[0, 1], [240, 0.25]]));
  await writeFile(paths[2], impulseResponse([]));
  const opened = await page.request.post(server.url + '/api/open', {
    headers: { Authorization: 'Bearer ' + server.token }, data: { paths },
  });
  expect(opened.ok()).toBe(true);
  await page.goto(server.url + '/?token=' + server.token);
  await expect(page.getByRole('button', { name: '▸ IPython' })).toHaveCount(0);
  await page.locator('.view-modes').first().getByText('I', {exact:true}).click();
  await page.locator('.impulse-scales').getByRole('button', { name: 'Arrivals' }).click();
  const comparison = page.getByRole('region', { name: 'RIR comparison' });
  const table = comparison.getByRole('table');
  await expect(comparison.locator('.arrival-stem')).toHaveCount(4);
  await expect(table.locator('tbody tr').first()).toContainText('48010.0005.000-6.02');
  await expect(table.locator('tbody tr').nth(1)).toContainText('2405.0005.000-12.04');
  await expect(table.locator('tbody tr').last()).toContainText('No match');
  await comparison.getByRole('button', { name: /τ 480/ }).click();
  await comparison.getByRole('button', { name: 'File time' }).click();
  await expect(table.locator('tbody tr').nth(1)).toContainText('No match');
  await comparison.locator('input[type=file]').setInputFiles({
    name: 'room.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
      room_m: [9,8,5], source_m: [1,2,2], mics_m: [[4,2,2]], sr, reflection: 0.5,
    })),
  });
  await expect(comparison.getByRole('button', { name: /Floor/ })).toBeVisible();
  await comparison.getByRole('button', { name: 'STFT', exact: true }).click();
  await expect(comparison.locator('canvas[width="257"]')).toHaveCount(3);
  await comparison.locator('.rir-spectrum-plot').first().click();
  await expect(comparison.locator('.rir-spectrum').first()).toContainText('dB');
  await comparison.getByRole('button', { name: 'Arrivals' }).click();
  await comparison.getByRole('button', { name: /τ 480/ }).click();
  await table.getByTitle('Inspect sample').first().click();
  await expect(comparison).toHaveCount(0);
  await expect(page.locator('.timeline span').first()).toHaveText('9.000 ms');
  await expect(page.locator('.timeline span').last()).toHaveText('11.000 ms');
  await expect(page.locator('.lane')).toHaveCount(3);
});
