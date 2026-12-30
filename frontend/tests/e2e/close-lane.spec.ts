import type { Lane } from '../../src/api/types';
import { test, expect } from './fixtures';

test('closing a view keeps the edited lane, closing the lane confirms and removes all its views', async ({ page, server }) => {
  const headers = { Authorization: `Bearer ${server.token}` };
  const opened = await page.request.post(`${server.url}/api/open`, {
    headers, data: { paths: [server.audio, server.audio] },
  });
  expect(opened.ok()).toBe(true);
  const { lanes: [edited, other] } = await opened.json() as { lanes: Lane[] };
  const edit = await page.request.post(`${server.url}/api/lanes/${edited.id}/edit`, {
    headers, data: { op: 'invert' },
  });
  expect(edit.ok()).toBe(true);
  await page.goto(`${server.url}/?token=${server.token}`);

  const views = page.locator(`[data-lane-id="${edited.id}"]`);
  const first = views.first();
  await expect(first.getByLabel('Unsaved changes')).toBeVisible();
  await first.getByTitle('Add view').click();
  await expect(views).toHaveCount(2);
  await first.getByRole('button', { name: 'Close lane view' }).click();
  await expect(views).toHaveCount(1);
  await expect(first.getByLabel('Unsaved changes')).toBeVisible();
  await first.getByTitle('Add view').click();
  await expect(views).toHaveCount(2);

  const prompts: string[] = [];
  page.once('dialog', async dialog => { prompts.push(dialog.message()); await dialog.dismiss(); });
  await first.getByRole('button', { name: 'Close lane', exact: true }).click();
  expect(prompts).toEqual([`Discard unsaved changes to ${edited.name}?`]);
  await expect(views).toHaveCount(2);
  await page.getByRole('button', { name: '中文', exact: true }).click();
  await expect(first.getByRole('button', { name: '关闭此视图' })).toBeVisible();
  page.once('dialog', async dialog => { prompts.push(dialog.message()); await dialog.accept(); });
  await views.last().getByRole('button', { name: '关闭音轨', exact: true }).click();
  expect(prompts[1]).toBe(`放弃对 ${edited.name} 的未保存修改？`);
  await expect(views).toHaveCount(0);
  await expect(page.locator('.lane')).toHaveAttribute('data-lane-id', other.id);
});

test('recording into a lane disables its close button and the view close button', async ({ page, server }) => {
  const opened = await page.request.post(`${server.url}/api/open`, {
    headers: { Authorization: `Bearer ${server.token}` }, data: { paths: [server.audio] },
  });
  expect(opened.ok()).toBe(true);
  const { lanes: [target] } = await opened.json() as { lanes: Lane[] };
  await page.routeWebSocket('**/ws?*', socket => socket.send(JSON.stringify({
    type: 'record_state', state: 'recording', mapping: [{ lane: target.id, channels: [0] }], start_time: 0, notice: null,
  })));
  await page.goto(`${server.url}/?token=${server.token}`);
  await expect(page.getByRole('button', { name: 'Close lane', exact: true })).toBeDisabled();
  await page.getByTitle('Add view').click();
  const second = page.locator('.lane').nth(1);
  await expect(second.getByRole('button', { name: 'Close lane', exact: true })).toBeDisabled();
  await expect(second.getByRole('button', { name: 'Close lane view' })).toBeDisabled();
});
