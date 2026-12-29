import { writeFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';

async function load(page: Page, server: { url: string; token: string; audio: string }) {
  await page.goto(`${server.url}/?token=${server.token}`);
  const response = await page.request.post(`${server.url}/api/open`, {
    headers: { Authorization: 'Bearer ' + server.token }, data: { paths: [server.audio] },
  });
  expect(response.ok()).toBe(true);
  await expect(page.locator('.lane')).toHaveCount(1);
  await page.locator('header strong').click();
  await page.keyboard.press('0');
}

async function stroke(page: Page, selector: string, start: number, end: number) {
  const rect = await page.locator(selector).evaluate(node => node.getBoundingClientRect().toJSON() as {x:number;y:number;width:number;height:number});
  await page.mouse.move(rect.x + rect.width * .15, rect.y + rect.height * start);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width * .75, rect.y + rect.height * end, { steps: 8 });
  await page.mouse.up();
}

test('holds a frame, fits EQ to a box, previews without editing and erases one undoable stroke', async ({page, server}) => {
  await load(page, server);
  await expect(page.locator('.lab-peak')).toContainText('A4');
  await page.getByRole('button',{name:'Hold',exact:true}).click();
  await expect(page.getByLabel('Frequency analysis plot')).toHaveAttribute('data-series-count','2');
  await page.getByLabel('Spectrum style').selectOption('bars');
  await page.getByTitle('Remove hold 1 (dBFS)').click();
  await expect(page.getByLabel('Frequency analysis plot')).toHaveAttribute('data-series-count','1');
  await page.getByTitle('Time-frequency selection (E)').click();
  await stroke(page,'.tf-surface',.7,.95);
  await page.getByRole('button',{name:'EQ',exact:true}).click();
  const eq = page.getByLabel('Selection equalizer');
  await expect(eq.getByLabel('Analysis range')).toHaveValue('time');
  await eq.getByLabel('Hz',{exact:true}).fill('440');
  await eq.getByLabel('dB',{exact:true}).fill('-12');
  await expect(eq.locator('polyline')).toBeVisible();
  await page.screenshot({path:'test-results/screens/selection-eq.png'});
  const pcm = page.waitForResponse(r => r.url().includes('/pcm?') && new URL(r.url()).searchParams.has('eq'));
  await eq.getByText('Preview EQ').click();
  const preview = await pcm;
  expect(preview.ok()).toBe(true);
  expect(JSON.parse(new URL(preview.url()).searchParams.get('eq') as string)).toMatchObject({bands:[{hz:440,gain_db:-12}]});
  await expect(page.getByLabel('Unsaved changes')).toHaveCount(0);
  await eq.getByText('Apply EQ').click();
  await expect(page.getByLabel('Unsaved changes')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.getByLabel('Unsaved changes')).toHaveCount(0);
  await page.keyboard.press('b');
  const edit = page.waitForResponse(r => r.url().endsWith('/edit'));
  await stroke(page,'.brush-surface canvas',.88,.90);
  const erased = await edit;
  expect(erased.ok()).toBe(true);
  const body = erased.request().postDataJSON() as {params:{brush:{points:number[][]};gain_db:string}};
  expect(body.params.gain_db).toBe('-inf');
  expect(body.params.brush.points.length).toBeGreaterThan(5);
  await expect(page.getByLabel('Unsaved changes')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.getByLabel('Unsaved changes')).toHaveCount(0);
  await page.close();
});

test('measures a stereo pair and jumps from diagnostics to the source', async ({page, server}) => {
  const bytes = Buffer.alloc(44 + 4 * 8000);
  server.bytes.copy(bytes,0,0,44);
  bytes.writeUInt32LE(bytes.length - 8,4); bytes.writeUInt16LE(2,22); bytes.writeUInt32LE(32000,28);
  bytes.writeUInt16LE(4,32); bytes.writeUInt32LE(bytes.length-44,40);
  for (let i=0; i<6000; i++) {
    const value = server.bytes.readInt16LE(44+2*i);
    bytes.writeInt16LE(value,44+4*i); bytes.writeInt16LE(-value,46+4*i);
  }
  await writeFile(server.audio,bytes);
  await load(page, server);
  await page.getByText('Inspect',{exact:true}).click();
  const panel = page.getByLabel('Signal inspection');
  await expect(panel.getByText('Peak (dBFS)')).toBeVisible();
  await expect(panel.locator('canvas')).toBeVisible();
  await panel.getByText('Phase',{exact:true}).click();
  await expect(panel.locator('.lab-metrics')).toContainText('Correlation-1');
  await page.screenshot({path:'test-results/screens/phase.png'});
  await panel.getByText('Loudness',{exact:true}).click();
  await expect(panel.locator('.lab-metrics')).toContainText(/Integrated \(LUFS\)-\d+/);
  await expect(panel.getByText(/Short-term and LRA/)).toBeVisible();
  await panel.getByText('Diagnostics',{exact:true}).click();
  await panel.getByRole('button',{name:/Silence · 0.7500/}).click();
  await expect(page.getByLabel('Start',{exact:true})).toHaveValue(/0\.750/);
  await expect(page.getByLabel('End',{exact:true})).toHaveValue(/1\.000/);
  await expect(page.getByLabel('Unsaved changes')).toHaveCount(0);
  await page.close();
});
