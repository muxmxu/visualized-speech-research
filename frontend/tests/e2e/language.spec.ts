import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, expect } from './fixtures';

test('language follows the listening pack into the editor without resetting the comparison or selection', async ({ page, server }) => {
  const pack = await realpath(server.home);
  const dir = 'scene';
  await mkdir(join(pack, dir));
  for (const id of ['ref', 'test']) await writeFile(join(pack, dir, id + '.wav'), server.bytes);
  await writeFile(join(pack, 'manifest.json'), JSON.stringify({
    scenes: [{ dir, tracks: { ref: { file: 'ref.wav' }, test: { file: 'test.wav' } } }],
  }));
  await writeFile(join(pack, 'comparison.toml'), `title="中文实验"
[[conditions]]
id="ref"
label="参考音频"
note="原始"
[[conditions]]
id="test"
label="Model B"
note="Synthesized"
`);
  const url = server.url + '/?token=' + server.token;
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const requests: string[] = [];
  page.on('request', r => requests.push(new URL(r.url()).pathname));
  await page.goto(url + '#listen=' + encodeURIComponent(pack));
  await button('A/B 对比').click();
  await page.getByLabel('A 条件').selectOption('1');
  await button('EN').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByLabel('Condition A')).toHaveValue('1');
  await expect(page.getByLabel('Waveform 参考音频', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '中文实验' })).toBeVisible();
  await button('Spectrogram').click();
  await expect(page.getByLabel('Spectrogram Model B', { exact: true })).toBeVisible();
  await expect(button('EN')).toHaveAttribute('aria-pressed', 'true');
  await page.screenshot({ path: 'test-results/screens/language-listening-en.png', animations: 'disabled' });
  await expect(page.locator('.listen-room')).toHaveCSS('color-scheme', 'dark');
  await expect(button('Workbench')).toHaveCSS('border-radius', '0px');
  await button('Workbench').click();
  await expect(page.getByLabel('Lane name')).toHaveCount(2);
  await page.getByLabel('Analysis method').selectOption('full');
  await page.getByLabel('End', { exact: true }).fill('0.750');
  await page.getByLabel('End', { exact: true }).press('Enter');
  await button('中文').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await expect(page.getByLabel('结束', { exact: true })).toHaveValue('0.750');
  await expect(page.getByLabel('分析方法')).toHaveValue('full');
  await expect(page.getByLabel('音轨名称').first()).toHaveValue('参考音频');
  await expect(page.getByText('频率分析', { exact: true })).toBeVisible();
  await expect(page.locator('header').getByRole('button', {name:'录音', exact:true})).toBeVisible();
  await expect(page.getByLabel('频率分析图')).toContainText('参考音频 · 整段 FFT');
  await expect(page.getByLabel('频率分析图')).toHaveAttribute('data-curve-ids', /:full$/);
  await expect(button('中文')).toHaveAttribute('aria-pressed', 'true');
  await page.screenshot({ path: 'test-results/screens/language-workbench-zh.png', animations: 'disabled' });
  await expect(button('试听')).toHaveCSS('border-radius', '0px');
  await button('试听').click();
  await expect(page.getByLabel('A 条件')).toHaveValue('1');
  await expect(page.getByRole('main').getByLabel('频谱 Model B', { exact: true })).toBeVisible();
  expect(requests.filter(p => p === '/api/listening/scene')).toHaveLength(1);
  await page.goto(url);
  await expect(page.getByText('频率分析', { exact: true })).toBeVisible();
  await button('EN').click();
  await expect(page.getByText('Frequency Analysis', { exact: true })).toBeVisible();
  await button('Listen').click();
  await expect(button('Workbench')).toBeVisible();
  await page.reload();
  await expect(button('Listen')).toBeVisible();
});
