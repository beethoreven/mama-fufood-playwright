import { gzipSync } from 'node:zlib';
import { LIN, MEI, SECOND, asked, enterConsole, expect, logBundle, openReport, openTab, opened, row, test, type Mff } from './app.ts';

const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY).toISOString();

/** 直接放很多則，第 1 則最新。 */
const many = (mff: Mff, count: number) => mff.sql(
  `INSERT INTO feedback (id, received_at, email, kind, description, device_time, install_id, app_version, build_number, device_model, os_version, snapshot)
   SELECT gen_random_uuid(), now() - n * interval '1 minute', %s, 'suggestion', '第 ' || n || ' 則', 'x', 'x', '3.9.0', '1', '某支手機', 'x', '{}' FROM generate_series(1, ${count}) n`, [LIN]);

test('清單每頁 50 則，新的在前面，沒有 Email', { tag: '@ADM-26' }, async ({ page, mff }) => {
  await many(mff, 50);
  const long = `最新的一則${'很長的描述'.repeat(100)}結尾`;
  await (await mff.phone(MEI)).sent({ kind: 'problem', description: long });
  await enterConsole(page, mff);
  const reply = page.waitForResponse((r) => r.url().includes('/api/admin/feedback?'));
  await openTab(page, '意見回饋');
  expect(await (await reply).text()).not.toContain('@example.com');

  const rows = page.getByRole('row').filter({ has: page.getByRole('cell') }).filter({ visible: true });
  await expect(rows).toHaveCount(50);
  const first = rows.first();
  for (const text of ['GMT+8', '遇到問題', '新的', '最新的一則', '3.10.0', 'Pixel 9']) await expect(first).toContainText(text);
  await expect(first, '只有描述的開頭').not.toContainText('結尾');
  await expect(rows.nth(1)).toContainText('第 1 則');
  await expect(page.getByText('共 51 則')).toBeVisible();
  expect(await page.getByRole('main').innerText()).not.toContain('@example.com');

  await page.getByRole('button', { name: '下一頁' }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('第 50 則');
  await page.getByRole('button', { name: '上一頁' }).click();
  await expect(rows).toHaveCount(50);
});

test('四種篩選與則數', { tag: '@ADM-27' }, async ({ page, mff }) => {
  const phone = await mff.phone(MEI);
  await phone.sent({ description: '建議甲', app_version: '3.9.0', device_model: '手機甲' });
  await phone.sent({ description: '問題乙', kind: 'problem', device_model: '手機乙' });
  const { id } = await phone.sent({ description: '問題丙', kind: 'problem', device_model: '手機甲' });
  await (await mff.admin()).do('PATCH', `/feedback/${id}`, { status: 'done' });
  await enterConsole(page, mff);
  await openTab(page, '意見回饋');
  const all = ['建議甲', '問題乙', '問題丙'];
  for (const [filter, choice, wanted] of [['類型', '遇到問題', ['問題乙', '問題丙']], ['狀態', '已處理', ['問題丙']], ['版本', '3.9.0', ['建議甲']], ['機型', '手機甲', ['建議甲', '問題丙']]] as const) {
    await page.getByLabel(filter).filter({ visible: true }).selectOption(choice);
    await expect(page.getByText(`共 ${wanted.length} 則`)).toBeVisible();
    for (const text of all) await expect(row(page, text), `${filter}＝${choice}：${text}`).toBeVisible({ visible: (wanted as readonly string[]).includes(text) });
    await page.getByLabel(filter).filter({ visible: true }).selectOption('全部');
    await expect(page.getByText('共 3 則')).toBeVisible();
  }
});

test('篩選的值已經沒有資料時，自動回到全部', { tag: '@ADM-39' }, async ({ page, mff }) => {
  const phone = await mff.phone(MEI);
  await phone.sent({ description: '留下來的', device_model: '手機甲' });
  await phone.sent({ description: '要刪掉的', device_model: '手機乙', app_version: '3.9.0' });
  await enterConsole(page, mff);
  await openTab(page, '意見回饋');
  await page.getByLabel('機型').selectOption('手機乙');
  await expect(page.getByText('共 1 則')).toBeVisible();
  await openReport(page, '要刪掉的');
  await asked(page, () => opened(page).getByRole('button', { name: '刪除' }).click());
  await expect(page.getByText('已刪除')).toBeVisible();
  await expect(row(page, '留下來的')).toBeVisible();
  await expect(page.getByText('共 1 則')).toBeVisible();
  await expect(page.getByLabel('機型')).toHaveValue('');
});

test('刪掉最後一頁的最後一則，回到還有資料的那一頁', { tag: '@ADM-49' }, async ({ page, mff }) => {
  await many(mff, 51);
  await enterConsole(page, mff);
  await openTab(page, '意見回饋');
  await page.getByRole('button', { name: '下一頁' }).click();
  await openReport(page, '第 51 則');
  await asked(page, () => opened(page).getByRole('button', { name: '刪除' }).click());
  await expect(page.getByText('共 50 則')).toBeVisible();
  await expect(page.getByText('第 1 頁')).toBeVisible();
  await expect(row(page, '第 50 則')).toBeVisible();
  await expect(page.getByRole('row').filter({ has: page.getByRole('cell') }).filter({ visible: true })).toHaveCount(50);
});

test('打開一則，看得到全部內容', { tag: '@ADM-28' }, async ({ page, mff }) => {
  const install_id = '12345678-1234-4234-8234-123456789abc';
  const { id } = await (await mff.phone(MEI)).sent({
    kind: 'problem', description: '第一行\n第二行', install_id, device_time: '2026-12-01T12:34:00+08:00', os_version: 'Android 16（測試）',
    snapshot: { settings: { theme: 'dark' }, records: 42 },
    attachment: logBundle({ logs: [{ t: '12:00:01', lv: 'warn', c: 'sync.failed', status: 503 }], logcat: 'logcat 的內容', exit_reasons: ['上次的原因'], native_crash: '原生層的紀錄' }),
  });
  await enterConsole(page, mff);
  await openTab(page, '意見回饋');
  const report = await openReport(page, '第一行');
  for (const text of ['遇到問題', id, '第一行', '第二行', MEI, '2026-12-01 12:34 GMT+8', '3.10.0', 'Pixel 9', 'Android 16（測試）', install_id, '"theme": "dark"', '"records": 42',
    '12:00:01', 'sync.failed', '503', 'logcat 的內容', '上次的原因', '原生層的紀錄']) await expect(report).toContainText(text);
  await expect(report).toContainText(/收到：\d{4}-\d\d-\d\d \d\d:\d\d GMT\+8/);
  await report.getByRole('button', { name: '關閉' }).click();
  await expect(opened(page)).toBeHidden();
});

test('內容不正常的也打得開、刪得掉', { tag: '@ADM-29' }, async ({ page, mff }) => {
  const deep = (depth: number) => '['.repeat(depth) + ']'.repeat(depth);
  const odd: Record<string, { snapshot?: string; attachment?: Buffer }> = {
    記錄檔不是gzip: { attachment: Buffer.from('not gzip') },
    記錄檔不是物件: { attachment: gzipSync('[1, 2]') },
    記錄檔巢狀太深: { attachment: gzipSync(`{"logs": [{"a": ${deep(60_000)}}]}`) },
    記錄檔的行是空的: { attachment: gzipSync('{"logs": [null, 1, "x", {"t": {"toString": 1}, "lv": null}], "exit_reasons": {"length": 3}, "logcat": 5}') },
    記錄檔的清單不是清單: { attachment: gzipSync('{"logs": "x"}') },
    記錄檔的數字太大: { attachment: gzipSync('{"logs": [{"t": "12:00:01", "c": "sync", "n": 1e400}]}') },
    快照不是物件: { snapshot: '"只是文字"' },
    快照巢狀很深: { snapshot: `{"a": ${deep(3000)}}` },
  };
  for (const [description, content] of Object.entries(odd)) await mff.stored({ description, ...content });
  await enterConsole(page, mff);
  await openTab(page, '意見回饋');
  for (const description of Object.keys(odd)) {
    const report = await openReport(page, description);
    await expect(report).toContainText(description);
    await asked(page, () => report.getByRole('button', { name: '刪除' }).click());
    await expect(row(page, description)).toBeHidden();
  }
  await expect(page.getByText('共 0 則')).toBeVisible();
});

test('資料量已滿而沒有收記錄檔時，寫明原因', { tag: '@ADM-40' }, async ({ page, mff }) => {
  await mff.config({ feedback_table_limit_mb: 0 });
  expect(await (await mff.phone(MEI)).sent({ kind: 'problem', description: '滿了才送的', attachment: logBundle() })).toMatchObject({ status: 'received', attachment_dropped: true });
  await enterConsole(page, mff);
  await openTab(page, '意見回饋');
  const report = await openReport(page, '滿了才送的');
  await expect(report).toContainText(/資料量.*滿.*記錄檔.*沒有收/);
  await expect(report).not.toContainText('「提供建議」不附記錄檔');
});

test('改狀態與備註，刪除', { tag: '@ADM-30' }, async ({ page, mff }) => {
  await (await mff.phone(MEI)).sent({ description: '要處理的' });
  await enterConsole(page, mff);
  await openTab(page, '意見回饋');
  for (const [status, note] of [['處理中', '備'.repeat(2000)], ['已處理', '回信了'], ['不處理', '']]) {
    const report = await openReport(page, '要處理的');
    await report.getByRole('combobox').selectOption(status);
    await report.getByRole('textbox').fill(note);
    await report.getByRole('button', { name: '儲存' }).click();
    await expect(row(page, '要處理的')).toContainText(status);
    const again = await openReport(page, '要處理的');
    await expect(again.getByRole('combobox').locator('option:checked')).toHaveText(status);
    await expect(again.getByRole('textbox')).toHaveValue(note);
  }
  await asked(page, () => opened(page).getByRole('button', { name: '刪除' }).click());
  await expect(row(page, '要處理的')).toBeHidden();
  expect(await mff.sql('SELECT count(*) FROM feedback')).toEqual([[0]]);
});

test('別人剛改過的狀態與備註不會被蓋掉', { tag: '@ADM-45' }, async ({ page, mff, visitor }) => {
  const { id } = await (await mff.phone(MEI)).sent({ description: '要處理的' });
  const [admin] = await mff.admins();
  const theirs = await visitor();
  await enterConsole(page, mff);
  await enterConsole(theirs, mff, SECOND);
  const open = async () => {
    for (const each of [page, theirs]) await openTab(each, '意見回饋');
    return [await openReport(page, '要處理的'), await openReport(theirs, '要處理的')];
  };
  const now = () => admin.do('GET', `/feedback/${id}`);

  let [mine, other] = await open();
  await other.getByRole('combobox').selectOption('已處理');
  await other.getByRole('button', { name: '儲存' }).click();
  await expect(row(theirs, '要處理的')).toContainText('已處理');
  await mine.getByRole('textbox').fill('回信了');
  await mine.getByRole('button', { name: '儲存' }).click();
  await expect(page.getByText('已儲存')).toBeVisible();
  expect(await now(), '各改各的').toMatchObject({ status: 'done', admin_note: '回信了' });

  [mine, other] = await open();
  await other.getByRole('textbox').fill('他說已經好了');
  await other.getByRole('button', { name: '儲存' }).click();
  await expect.poll(async () => (await now()).admin_note).toBe('他說已經好了');
  await mine.getByRole('textbox').fill('再問一次');
  await mine.getByRole('button', { name: '儲存' }).click();
  await expect(page.getByText(/備註.*沒有儲存/)).toBeVisible();
  await expect(mine.getByRole('textbox')).toHaveValue('再問一次');
  expect((await now()).admin_note, '改到同一個').toBe('他說已經好了');
});

test('依 Email 刪除一個人的全部意見回饋', { tag: '@ADM-31' }, async ({ page, mff }) => {
  const mei = await mff.phone(MEI);
  await mei.sent({ description: '她的第一則' });
  await mei.sent({ description: '她的第二則' });
  await (await mff.phone(LIN)).sent({ description: '另一個人的' });
  await enterConsole(page, mff);
  await openTab(page, '意見回饋');
  await page.getByPlaceholder('email@example.com').fill(` ${MEI.toUpperCase()} `);
  await asked(page, () => page.getByRole('button', { name: '全部刪除' }).click());
  await expect(page.getByText('已刪除 2 則')).toBeVisible();
  await expect(page.getByText('共 1 則')).toBeVisible();
  await expect(row(page, '另一個人的')).toBeVisible();
  expect(await mff.sql('SELECT email FROM feedback')).toEqual([[LIN]]);
});

test('最長保留 90 天', { tag: '@API-30' }, async ({ mff }) => {
  const left = async () => (await mff.sql('SELECT description FROM feedback ORDER BY 1')).flat();
  await mff.stored({ description: '89 天前', received_at: daysAgo(89) });
  await mff.stored({ description: '91 天前', received_at: daysAgo(91) });
  await (await mff.admin()).do('GET', '/feedback');
  expect(await left(), '管理員看清單之後').toEqual(['89 天前']);

  await mff.stored({ description: '92 天前', received_at: daysAgo(92) });
  await (await mff.phone(LIN)).sent({ description: '今天的' });
  expect(await left(), '有人送出之後').toEqual(['89 天前', '今天的'].sort());
});
