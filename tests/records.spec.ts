import { randomUUID } from 'node:crypto';
import { ADMIN, MEI, SECOND, enterConsole, expect, openTab, test } from './app.ts';

test('操作紀錄的內容與分頁，只能看', { tag: '@ADM-36' }, async ({ page, mff }) => {
  const admin = await mff.admin();
  await mff.sql(`INSERT INTO admin_audit_log (at, actor, action, target, result)
                 SELECT now() - interval '1 hour' - n * interval '1 minute', 'old@example.com', 'admin.update_food', 'item_id=' || (1000 + n), 'ok' FROM generate_series(1, 55) n`);
  // 編號越大越新：把上面 55 筆排回時間順序。
  await mff.sql('UPDATE admin_audit_log SET id = id + 10000');
  await mff.sql("UPDATE admin_audit_log a SET id = r.n FROM (SELECT id, row_number() OVER (ORDER BY at) AS n FROM admin_audit_log) r WHERE a.id = r.id");
  await mff.sql("SELECT setval(pg_get_serial_sequence('admin_audit_log', 'id'), 20000)");
  await admin.do('POST', '/admins', { email: SECOND });
  const second = await mff.admin(SECOND);
  expect((await admin.call('PUT', '/app-config', { update_url: 'https://example.com/' })).status()).toBe(400);
  await mff.sql('DELETE FROM admins');
  await mff.forget();
  expect((await second.call('GET', '/admins')).status()).toBe(403);

  await enterConsole(page, mff);
  await openTab(page, '操作紀錄');
  const rows = page.getByRole('row').filter({ has: page.getByRole('cell') }).filter({ visible: true });
  await expect(rows).toHaveCount(50);
  const newest = await rows.evaluateAll((all) => all.slice(0, 6).map((tr) => [...(tr as HTMLTableRowElement).cells].map((cell) => cell.innerText.trim())));
  expect(newest[0]).toEqual([expect.stringMatching(/^\d{4}-\d\d-\d\d \d\d:\d\d GMT\+8$/), ADMIN, '登入', '-', '成功']);
  expect(newest.slice(1).map(([, ...rest]) => rest)).toEqual([
    [SECOND, expect.any(String), '-', '被拒'],
    [ADMIN, '修改 App 版本設定', '-', '失敗'],
    [SECOND, '登入', '-', '成功'],
    [ADMIN, '新增管理員', SECOND, '成功'],
    [ADMIN, '登入', '-', '成功'],
  ]);

  await page.getByRole('button', { name: '載入更早的' }).click();
  await expect(rows).toHaveCount(61);
  await expect(rows.last()).toContainText('item_id=1055');
  await expect(page.getByRole('button', { name: '載入更早的' })).toBeHidden();
  await expect(page.getByRole('main').getByRole('button', { name: /刪除|修改|編輯|清除/ }).filter({ visible: true })).toHaveCount(0);
});

test('每一種修改、登入與查看意見回饋都有紀錄', { tag: '@API-36' }, async ({ mff }) => {
  const admin = await mff.admin();
  const { id } = await (await mff.phone(MEI)).sent();
  const [group, food, unit] = [await admin.group('新分組'), await admin.food(1, '新食材'), await admin.unit('新單位')];
  const actions: [string, string, string, unknown?][] = [
    ['reload_cache', 'POST', '/cache/reload'], ['put_app_config', 'PUT', '/app-config', { dataset_notice: '請更新' }],
    ['update_group', 'PATCH', `/groups/${group}`, { sort: 1 }], ['update_food', 'PATCH', `/foods/${food}`, { sort: 1 }], ['update_unit', 'PATCH', `/units/${unit}`, { sort: 1 }],
    ['delete_group', 'DELETE', `/groups/${group}`], ['delete_food', 'DELETE', `/foods/${food}`], ['delete_unit', 'DELETE', `/units/${unit}`],
    ['list_feedback', 'GET', '/feedback'], ['get_feedback', 'GET', `/feedback/${id}`], ['update_feedback', 'PATCH', `/feedback/${id}`, { status: 'done' }],
    ['delete_feedback', 'DELETE', `/feedback/${id}`], ['delete_feedback_by_email', 'POST', '/feedback/delete-by-email', { email: MEI }],
    ['add_admin', 'POST', '/admins', { email: SECOND }], ['remove_admin', 'DELETE', `/admins/${SECOND}`],
  ];
  for (const [, method, path, data] of actions) await admin.do(method, path, data);
  await admin.do('PATCH', '/units/2', { name: 'ml' });
  await admin.published('units');
  expect((await admin.publish('units')).status(), '沒有要發布的修改').toBe(400);
  expect((await admin.call('PATCH', `/feedback/${randomUUID()}`, { status: 'done' })).status()).toBe(404);
  await admin.do('POST', '/logout-all');

  const found = (await (await mff.admin()).audit()).map(({ actor, action, result }) => `${actor} ${action.split('.').pop()} ${result}`);
  const wanted = [...actions.map(([name]) => name), 'login', 'create_group', 'create_food', 'create_unit', 'publish', 'logout_all'];
  for (const name of wanted) expect.soft(found, name).toContain(`${ADMIN} ${name} ok`);
  for (const name of ['update_feedback', 'publish']) expect.soft(found).toContain(`${ADMIN} ${name} failed`);
});

test('快取與資料庫的版本，重新載入快取', { tag: '@ADM-37' }, async ({ page, mff }) => {
  const website = 'https://mama-fufood.github.io/mama-fufood-web/';
  const phone = await mff.phone(MEI);
  const admin = await mff.admin();
  await admin.do('PATCH', '/units/2', { name: 'ml' });
  const units = await admin.published('units');
  const foods = (await phone.catalog()).food_list.version;
  await enterConsole(page, mff);
  await openTab(page, '系統');
  await expect(page.getByText('一致', { exact: true })).toBeVisible();
  for (const where of ['快取版本', '資料庫版本']) {
    const line = page.getByText(new RegExp(`${where}：.*${foods}.*${units}`));
    await expect(line, where).toBeVisible();
  }

  await mff.sql("UPDATE app_config SET update_url = %s, updated_at = '2026-12-01T00:00:00Z'", [website]);
  await openTab(page, '系統');
  await expect(page.getByText('不一致', { exact: true })).toBeVisible();
  await expect(page.getByText('資料庫的 App 版本設定：2026-12-01 08:00 GMT+8')).toBeVisible();
  await openTab(page, '公用資料');
  await expect(page.getByText('快取和資料庫的內容不一致')).toBeVisible();
  expect((await phone.checked()).update_url).toBe('');

  await openTab(page, '系統');
  await page.getByRole('button', { name: '重新載入快取' }).click();
  await expect(page.getByText('一致', { exact: true })).toBeVisible();
  await expect(page.getByText('快取的 App 版本設定：2026-12-01 08:00 GMT+8')).toBeVisible();
  expect((await phone.checked()).update_url).toBe(website);
});

test('意見回饋的資料量到上限時顯示警告', { tag: '@ADM-41' }, async ({ page, mff }) => {
  const warning = page.getByText(/意見回饋.*不收記錄檔/);
  await (await mff.phone(MEI)).sent({ kind: 'problem' });
  const size = (mb: number) => mff.sql('UPDATE feedback SET attachment_bytes = %s', [mb * 1024 * 1024]);
  await size(149);
  await enterConsole(page, mff);
  await expect(warning).toBeHidden();
  await size(150);
  await openTab(page, '公用資料');
  await expect(warning).toBeVisible();
  await expect(warning).toContainText('已達 150 MB（上限 150 MB）');
});

test('匯出格式的版本與欄位定義，只能看', { tag: '@ADM-58' }, async ({ page, mff }) => {
  await enterConsole(page, mff);
  await openTab(page, '系統');
  const versions = page.getByRole('group').filter({ hasText: /第 \d+ 版/ });
  await expect(versions).toHaveCount(2);
  for (const [index, { app, field }] of [{ app: '0.1.0', field: null }, { app: '1.0.0', field: '"digestive"' }].entries()) {
    const version = versions.nth(index);
    await expect(version).toContainText(`第 ${index} 版`);
    await expect(version).toContainText(`最低 App ${app}`);
    const definition = version.getByText('"format_version"').first();
    await expect(definition).toBeHidden();
    await version.getByText(new RegExp(`^第 ${index} 版`)).click();
    await expect(definition).toBeVisible();
    await expect(definition).toContainText('"babies"');
    if (field) await expect(definition).toContainText(field);
    else await expect(definition).not.toContainText('"digestive"');
    await expect(version.locator('input, textarea, select, button')).toHaveCount(0);
  }
});
