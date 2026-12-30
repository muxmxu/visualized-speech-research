import { execFile } from 'node:child_process';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { test, expect } from './fixtures';

// Use Chromium's virtual output so the real Web Audio clock runs without a hardware device.
test.use({
  launchOptions: async ({ launchOptions }, use) => {
    await use({ ...launchOptions, args: [...(launchOptions.args ?? []), '--disable-audio-output'] });
  },
});

test('opens the local player and the same ordered scene with editable labels', async ({ page, server }) => {
  const pack = join(await realpath(server.home), 'two conditions');
  const scene = join(pack, 'scene');
  await mkdir(scene, { recursive: true });
  const source = join(scene, 'very-long-original-filename.wav');
  await writeFile(source, server.bytes);
  await writeFile(join(scene, 'sep.wav'), server.bytes);
  await writeFile(join(pack, 'comparison.toml'), `
[[conditions]]
id = "ref"
label = "Voice transfer (model A)"
note = "转换后语音"
[[conditions]]
id = "sep"
label = "Separated voice"
note = "没有变声"
`);
  await writeFile(join(pack, 'manifest.json'), JSON.stringify({ scenes: [
    { dir: 'scene', tracks: { sep: { file: 'sep.wav' }, ref: { file: 'very-long-original-filename.wav' } } },
  ] }));
  const player = join(pack, 'compare.html');
  await writeFile(player, '<!doctype html>\n<!-- research-listening:generated -->\n');
  const capture = join(server.home, 'browser');
  await writeFile(capture, '#!/bin/sh\nprintf "%s\\n" "$1" >> "$VSR_HOME/urls"\n', { mode: 0o700 });
  await promisify(execFile)('uv', ['run', '--no-sync', '--project', resolve('..'), 'vsr', player], {
    env: { ...process.env, VSR_HOME: server.home, BROWSER: `${JSON.stringify(capture)} %s` },
  });
  const urls = (await readFile(join(server.home, 'urls'), 'utf8')).trim().split('\n');
  expect(urls).toEqual([pathToFileURL(player).href, `${server.url}/?token=${server.token}`]);
  await page.goto(urls[1]);
  const names = page.getByLabel('Lane name');
  await expect(names).toHaveCount(2);
  await expect(names.first()).toHaveValue('Voice transfer (model A)');
  await expect(names.first()).toHaveAttribute('title', source);
  await expect(names.last()).toHaveValue('Separated voice');
  await expect(page.locator('.listening-note')).toHaveText(['转换后语音', '没有变声']);
  await expect(page.getByTitle('Solo').first()).toHaveClass(/active/);
  await expect(page.getByTitle('Solo').last()).not.toHaveClass(/active/);
  await expect(page.getByLabel('Spectrogram Separated voice')).toBeVisible();
  expect(await names.first().evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
  await page.locator('.lane-list').screenshot({ path: 'test-results/screens/listening.png' });
  await names.last().fill('My comparison');
  await names.last().press('Enter');
  await expect(page.getByLabel('Spectrogram My comparison')).toBeVisible();
  await expect(page.locator('.listening-note').last()).toHaveText('没有变声');
});

test('listen switches synchronized sources, isolates scenes and sends a pair to the editor', async ({ page, server }) => {
  const root = await realpath(server.home);
  const pack = join(root, 'agent_workspace', 'example', 'listening', 'aligned pair');
  const ids = ['ref', 'a', 'b'];
  const scenes = ['first', 'second'].map((dir, i) => ({
    dir, sid: 'Scene ' + (i+1), r: i / 2,
    tracks: Object.fromEntries(ids.map(id => [id, { file: id+'.wav' }])),
  }));
  const stereo = Buffer.from(server.bytes);
  stereo.writeUInt16LE(2, 22);
  stereo.writeUInt32LE(32000, 28);
  stereo.writeUInt16LE(4, 32);
  for (const {dir} of scenes) {
    await mkdir(join(pack, dir), { recursive:true });
    for (const id of ids) await writeFile(join(pack,dir,id+'.wav'), id === 'b' ? server.bytes : stereo);
  }
  await writeFile(join(pack,'manifest.json'), JSON.stringify({scenes}));
  await writeFile(join(pack,'comparison.toml'), 'title="Pair"\nquestion="Compare timing"\n'+ids.map(id =>
    `[[conditions]]\nid="${id}"\nlabel="Voice ${id}"\nnote="Source ${id}"\n`).join(''));
  const capture = join(server.home,'capture');
  await writeFile(capture, '#!/bin/sh\nprintf "%s" "$1" > "$VSR_HOME/listen-url"\n',{mode:0o700});
  await promisify(execFile)('uv', ['run','--no-sync','--project',resolve('..'),'vsr','listen',root], {
    env: { ...process.env, VSR_HOME:server.home, BROWSER:`${JSON.stringify(capture)} %s` },
  });
  const url = await readFile(join(root,'listen-url'),'utf8');
  expect(new URLSearchParams(new URL(url).hash.slice(1)).get('listen')).toBe(root);
  const requests: string[] = [];
  page.on('request', req => requests.push(new URL(req.url()).pathname));
  await page.goto(url);
  const button = (name: string) => page.getByRole('button', {name, exact:true});
  await expect(page.locator('.lr-track')).toHaveCount(3);
  await expect(page.locator('.lr-title')).toContainText('Compare timing');
  expect(requests).not.toContain('/api/listening/spectra');
  await button('A/B 对比').click();
  await button('频谱').click();
  await expect(page.locator('.lr-channel canvas')).toHaveCount(4);
  await page.getByLabel('A 条件').selectOption('1');
  await expect(page.getByLabel('B 条件')).toHaveValue('0');
  const plot = page.getByLabel('频谱 Voice a', {exact:true});
  const box = await plot.boundingBox();
  if (!box) throw new Error('Spectrum is missing');
  await page.mouse.move(box.x+box.width*.1,box.y+30);
  await page.mouse.down();
  await page.mouse.move(box.x+box.width*.35,box.y+30);
  await page.mouse.up();
  await expect(button('暂停')).toBeVisible();
  await expect(button('循环')).toHaveAttribute('aria-pressed','true');
  const selection = page.locator('.lr-selection');
  const interval = await selection.innerText();
  await page.keyboard.press('b');
  await expect(page.locator('.lr-bottom')).toContainText('Voice ref');
  await expect(selection).toHaveText(interval, { useInnerText: true });
  const clock = page.locator('.lr-clock');
  const time = await clock.innerText();
  await expect(clock).not.toHaveText(time, { useInnerText: true });
  await page.keyboard.press('3');
  await expect(page.getByLabel('B 条件')).toHaveValue('2');
  await expect(page.locator('.lr-channel canvas')).toHaveCount(3);
  await expect(page.getByLabel('Mono')).toHaveCount(1);
  await button('放大选段').click();
  await expect(page.getByLabel('时间平移')).toBeEnabled();
  await button('下一场景').click();
  await expect(page.locator('.lr-summary')).toContainText('Scene 2');
  await expect(page.getByLabel('B 条件')).toHaveValue('2');
  await expect(selection).toHaveCount(0);
  await expect(page.getByLabel('时间平移')).toBeDisabled();
  await expect(button('播放')).toBeVisible();
  expect(requests.filter(p => p === '/api/listening/scene')).toHaveLength(2);
  await expect(page.getByLabel('Lane name')).toHaveCount(0);
  await button('编辑 A/B ↗').click();
  const names = page.getByLabel('Lane name');
  await expect(names).toHaveCount(2);
  await expect(names.first()).toHaveValue('Voice b');
  await expect(names.last()).toHaveValue('Voice a');
  await expect(page.getByTitle('Solo').first()).toHaveClass(/active/);
  await button('试听').click();
  await expect(page.locator('.lr-summary')).toContainText('Scene 2');
  await expect(page.getByLabel('A 条件')).toHaveValue('1');
  await page.keyboard.press('a');
  await button('工作台').click();
  await expect(names.first()).toHaveValue('Voice a');
  await expect(names.last()).toHaveValue('Voice b');
  await expect(names).toHaveCount(2);
  await expect(page.locator('.file-list [aria-current=true]')).toHaveAttribute('title','a.wav');
  await expect(page.locator('.selected-view').getByLabel('Lane name')).toHaveValue('Voice a');
  await page.close();
});

test('Workbench follows the current WAV, directory and loop without duplicating edits', async ({page, server}) => {
  const pack = join(await realpath(server.home), 'my pack');
  const scene = join(pack, 'outputs', 'scene 02');
  await mkdir(scene, {recursive: true});
  await writeFile(join(scene, 'a.wav'), server.bytes);
  await writeFile(join(scene, 'b.wav'), server.bytes);
  await writeFile(join(pack, 'comparison.toml'), ['a','b'].map(id =>
    `[[conditions]]\nid="${id}"\nlabel="Model ${id}"\nnote="Source ${id}"\n`).join(''));
  await writeFile(join(pack, 'manifest.json'), JSON.stringify({ scenes: [
    { dir: 'scene 02', tracks: { a: {file:'outputs/scene 02/a.wav'}, b: {file:'outputs/scene 02/b.wav'} } },
  ] }));
  await page.goto(`${server.url}/?token=${server.token}#listen=${encodeURIComponent(pack)}`);
  const button = (name: string) => page.getByRole('button', {name, exact:true});
  const plot = page.getByLabel('波形 Model b', {exact:true});
  const box = await plot.boundingBox();
  if (!box) throw new Error('Waveform is missing');
  await page.mouse.move(box.x+box.width*.2,box.y+12);
  await page.mouse.down();
  await page.mouse.move(box.x+box.width*.8,box.y+12);
  await page.mouse.up();
  await button('暂停').click();
  const position = parseFloat(await page.locator('.lr-clock').innerText());
  await button('工作台').click();
  await expect(page.getByLabel('Directory', {exact:true})).toHaveValue(scene);
  await expect(page.locator('.file-list [aria-current=true]')).toHaveAttribute('title','b.wav');
  await expect(page.locator('.file-list button')).toHaveCount(2);
  const name = page.getByLabel('Lane name');
  await expect(name).toHaveValue('Model b');
  await expect(page.getByLabel('Spectrogram Model b')).toBeVisible();
  await expect(page.getByTitle('Loop (L)')).toHaveAttribute('aria-pressed','true');
  expect(Number(await page.getByLabel('Start',{exact:true}).inputValue())).toBeCloseTo(.2,2);
  expect(Number(await page.getByLabel('End',{exact:true}).inputValue())).toBeCloseTo(.8,2);
  await expect(page.locator('.measurements')).toContainText(position.toFixed(3));
  await name.fill('Local edit');
  await name.press('Enter');
  await expect(page.getByLabel('Spectrogram Local edit')).toBeVisible();
  await button('试听').click();
  await expect(page.locator('.lr-bottom')).toContainText('Model b');
  await expect(page.locator('.lr-selection')).toBeVisible();
  await button('工作台').click();
  await expect(page.locator('.listen-room')).toBeHidden();
  await expect(name).toHaveCount(1);
  await expect(name).toHaveValue('Local edit');
});

test('plain vsr routes a folder, a manifest and a specific WAV into the same scene', async ({page,server})=>{
  const home=await realpath(server.home);
  const folder=join(home,'ordinary folder #1');
  const pack=join(home,'old pack');
  const capture=join(home,'browser');
  await mkdir(folder);
  await writeFile(capture,'#!/bin/sh\nprintf "%s" "$1" > "$VSR_HOME/url"\n',{mode:0o700});
  const scenes = ['01','02'].map(dir=>({dir,files:{reference:{file:'a.wav'},model:{file:'b.wav'}}}));
  for (const {dir} of scenes) {
    await mkdir(join(pack,dir),{recursive:true});
    for (const file of ['a.wav','b.wav']) await writeFile(join(pack,dir,file),server.bytes);
  }
  await writeFile(join(pack,'manifest.json'),JSON.stringify({scenes}));
  async function launch(target:string) {
    await promisify(execFile)('uv',['run','--no-sync','--project',resolve('..'),'vsr',target],{
      env:{...process.env,VSR_HOME:home,BROWSER:`${JSON.stringify(capture)} %s`},
    });
    await page.goto(await readFile(join(home,'url'),'utf8'));
  }
  await launch(folder);
  const directory=page.getByLabel('Directory',{exact:true});
  await expect(directory).toHaveValue(folder);
  await expect(page.getByLabel('Lane name')).toHaveCount(0);
  await launch(pack);
  await expect(page.locator('.lr-track')).toHaveCount(2);
  await expect(page.getByLabel('Lane name')).toHaveCount(0);
  await page.getByRole('button',{name:'工作台',exact:true}).click();
  await expect(directory).toHaveValue(join(pack,'01'));
  await launch(join(pack,'02','b.wav'));
  await expect(directory).toHaveValue(join(pack,'02'));
  await expect(page.locator('.selected-view').getByLabel('Lane name')).toHaveValue('model');
  await expect(page.locator('.file-folder')).toHaveText('02');
  await page.getByRole('button',{name:'试听',exact:true}).click();
  await expect(page.locator('.lr-summary')).toContainText('02');
  await expect(page.locator('.lr-bottom')).toContainText('model');
});

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>(done => probe.listen(0, '127.0.0.1', done));
  const { port } = probe.address() as AddressInfo;
  await new Promise(done => probe.close(done));
  return port;
}

test('shared page plays a pack read-only and keeps it across a reload', async ({ page, server }) => {
  const root = await realpath(server.home);
  const pack = join(root, 'shared pack');
  const ids = ['ref', 'a', 'b'];
  for (const dir of ['first', 'second']) {
    await mkdir(join(pack, dir), { recursive: true });
    for (const id of ids) await writeFile(join(pack, dir, id + '.wav'), server.bytes);
  }
  await writeFile(join(pack, 'manifest.json'), JSON.stringify({
    checkpoints: 'run-7',
    scenes: ['first', 'second'].map(dir => ({ dir, gender: 'mixed', tracks:
      Object.fromEntries(ids.map(id => [id, { file: id + '.wav', gain: 2.5 }])) })),
  }));
  await writeFile(join(pack, 'comparison.toml'), 'title="Shared pair"\n' + ids.map(id =>
    `[[conditions]]\nid="${id}"\nlabel="Voice ${id}"\nnote="Source ${id}"\n` +
    (id === 'ref' ? '' : `[conditions.facts]\nmodel="net ${id}"\n`)).join(''));
  const home = join(server.home, 'share');
  const vsr = async (...args: string[]) => (await promisify(execFile)(
    'uv', ['run', '--no-sync', '--project', resolve('..'), 'vsr', 'listen', ...args],
    { env: { ...process.env, VSR_HOME: home } })).stdout.trim();
  const port = await freePort();
  try {
    const link = await vsr('--host', '127.0.0.1', '--port', String(port), pack);
    const paths = new Set<string>();
    const sockets: string[] = [];
    page.on('request', request => paths.add(new URL(request.url()).pathname));
    page.on('websocket', socket => sockets.push(socket.url()));
    await page.goto(link);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await expect(page.locator('.lr-track')).toHaveCount(3);
    await expect(page).toHaveTitle('Shared pair');
    expect(new URL(page.url()).hash).not.toContain('token');
    await expect(button('工作台')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /编辑/ })).toHaveCount(0);
    await expect(page.getByLabel('试听包路径')).toHaveCount(0);
    await button('播放').click();
    const clock = page.locator('.lr-clock');
    const time = await clock.innerText();
    await expect(clock).not.toHaveText(time, { useInnerText: true });
    await page.keyboard.press('2');
    await expect(page.locator('.lr-bottom')).toContainText('Voice a');
    await button('频谱').click();
    await expect(page.locator('.lr-channel canvas')).toHaveCount(1);
    const plot = page.getByLabel('频谱 Voice a', { exact: true });
    await plot.hover();
    await expect(page.locator('.lr-reading')).toHaveText(/ s · [\d.]+k? Hz · Mono$/);
    const pan = page.getByLabel('时间平移');
    await expect(pan).toBeDisabled();
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -500);
    await page.keyboard.up('Control');
    await expect(pan).toBeEnabled();
    await page.keyboard.down('Shift');
    await page.mouse.wheel(0, -500);
    await page.keyboard.up('Shift');
    await expect(page.getByLabel('频率平移')).toBeEnabled();
    await button('频率放大').click();
    await expect(page.getByLabel('频率平移')).toHaveValue('0');
    await page.getByText('实验详情与来源').click();
    await expect(page.getByRole('row', { name: 'model 未知 net a net b' })).toBeVisible();
    await page.getByText('清单中的其他记录').click();
    await expect(page.getByText('checkpoints  run-7')).toBeVisible();
    await expect(page.getByText('gender  mixed')).toBeVisible();
    await expect(page.getByText('gain  2.5')).toHaveCount(3);

    await page.reload();
    await expect(page.locator('.lr-track')).toHaveCount(3);
    await button('试听包').click();
    await expect(button('shared pack')).toHaveAttribute('aria-pressed', 'true');

    await page.goto('about:blank');
    await page.goto(`http://127.0.0.1:${port}/`);
    await button('shared pack').click();
    await expect(page.locator('.lr-track')).toHaveCount(3);
    expect(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('listen')).toBe(pack);
    await page.goto(`http://127.0.0.1:${port}/#listen=%2Fnot-shared`);
    await expect(page.getByText('这个试听包没有分享')).toBeVisible();

    const allowed = ['/api/ping', ...['catalog', 'pack', 'scene', 'spectra'].map(kind => '/api/listening/' + kind)];
    expect([...paths].filter(path => path.startsWith('/api') && !allowed.includes(path))).toEqual([]);
    expect([...paths].filter(path => path.startsWith('/ws'))).toEqual([]);
    expect(sockets).toEqual([]);

    await page.goto('about:blank');
    await page.goto(`http://127.0.0.1:${port}/#token=wrong`);
    await expect(page.getByRole('alert')).toContainText('链接无效或已失效');
    // Opening the complete link in the same tab only changes the fragment.
    await page.goto(link);
    await expect(page.locator('.lr-track')).toHaveCount(3);
    expect(new URL(page.url()).hash).not.toContain('token');
  } finally {
    await vsr('--stop');
  }
});
