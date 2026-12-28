import type { Dialog, Page } from '@playwright/test';
import { ADMIN, MEI, SECOND, asked, enterConsole, expect, openTab, settle, test } from './app.ts';

const save = (page: Page) => asked(page, () => page.getByRole('button', { name: '儲存' }).click());
const WEBSITE = 'https://mama-fufood.github.io/mama-fufood-web/';

test('四個設定儲存後，手機馬上拿到新的', { tag: ['@ADM-25', '@API-14', '@API-15'] }, async ({ page, mff }) => {
  await mff.release('3.11.0');
  const phone = await mff.phone(MEI);
  const { food_list, units } = await phone.catalog();
  await enterConsole(page, mff);
  await openTab(page, 'App 版本');
  await page.getByLabel('最低可用 App 版本').fill('3.11.0');
  await page.getByLabel('強制更新的原因').fill('修正判斷規則');
  await page.getByLabel('更新連結').fill(WEBSITE);
  await page.getByLabel('通知文字').fill('新的清單要更新 App 才看得到');
  await save(page);
  await expect(page.getByText('已儲存')).toBeVisible();
  await expect(page.getByText(/最後修改：\d{4}-\d\d-\d\d \d\d:\d\d GMT\+8/)).toContainText(ADMIN);

  const old = await phone.checked({ app_version: '3.10.9' });
  expect(old).toEqual({
    min_app_version: '3.11.0', force_update: true, force_reason: '修正判斷規則', update_url: WEBSITE, latest_version: '3.11.0', checks_left: 8, server_time: expect.any(String),
    datasets: { food_list, units },
  });
  expect(Math.abs(Date.parse(old.server_time) - Date.now())).toBeLessThan(60_000);
  for (const app_version of ['3.11.0', '3.12.0', '10.0.0']) expect(await phone.checked({ app_version }), app_version).toMatchObject({ force_update: false, force_reason: '' });
  expect((await phone.checked({ datasets: { units: { version: null, formats: [2] } } })).notice).toBe('新的清單要更新 App 才看得到');
});

test('原因最多 300 字，通知文字最多 200 字', { tag: '@ADM-25' }, async ({ mff }) => {
  const admin = await mff.admin();
  for (const [field, limit] of [['force_reason', 300], ['dataset_notice', 200]] as const) {
    await admin.do('PUT', '/app-config', { [field]: '字'.repeat(limit) });
    expect((await admin.call('PUT', '/app-config', { [field]: '字'.repeat(limit + 1) })).status(), field).toBe(400);
    expect((await admin.do('GET', '/app-config'))[field], field).toBe('字'.repeat(limit));
  }
});

test('內容不對時，用畫面上的名稱說明是哪一個欄位', { tag: '@ADM-57' }, async ({ page, mff }) => {
  await enterConsole(page, mff);
  for (const [name, text] of [['通知文字', '字'.repeat(201)], ['更新連結', WEBSITE + 'x'.repeat(501)]]) {
    await openTab(page, 'App 版本');
    await page.getByLabel(name).fill(text);
    await save(page);
    const message = page.getByRole('alert');
    await expect(message).toContainText(name);
    await expect(message).toContainText('字以內');
    await expect(message, '沒有英文的欄位代號').not.toContainText(/[a-z]+_[a-z]+/);
  }
});

/** 按「儲存」，回傳依序問了什麼。前面幾次按「確定」，問到第 cancelAt 次時按「取消」。 */
async function questionsOnSave(page: Page, cancelAt = Infinity): Promise<string[]> {
  const questions: string[] = [];
  const answer = (dialog: Dialog) => (questions.push(dialog.message()) === cancelAt ? dialog.dismiss() : dialog.accept());
  page.on('dialog', answer);
  await page.getByRole('button', { name: '儲存' }).click();
  await settle(page);
  page.off('dialog', answer);
  return questions;
}

const SURE = '儲存後立即生效。確定？';
const NO_REASON = '沒有寫強制更新的原因，手機上的更新畫面會沒有說明。還是要儲存嗎？';
/** 打開時的版本與原因，以及改成什麼。 */
const REASON_CASES: { what: string; before: [string, string]; now: [string, string]; asksAgain: boolean }[] = [
  { what: '版本調高，原因空白', before: ['3.9.0', ''], now: ['3.10.0', ''], asksAgain: true },
  { what: '版本調高，原因只打了空格', before: ['3.9.0', ''], now: ['3.9.1', '  '], asksAgain: true },
  { what: '清掉原本的原因', before: ['3.9.0', '修正判斷規則'], now: ['3.9.0', ''], asksAgain: true },
  { what: '版本調低，也清掉原本的原因', before: ['3.10.0', '修正判斷規則'], now: ['3.9.0', ''], asksAgain: true },
  { what: '只把版本調低', before: ['3.10.0', ''], now: ['3.9.0', ''], asksAgain: false },
  { what: '版本調高，寫了原因', before: ['3.9.0', ''], now: ['3.10.0', '修正判斷規則'], asksAgain: false },
  { what: '版本調高，本來就有原因', before: ['3.9.0', '修正判斷規則'], now: ['3.10.0', '修正判斷規則'], asksAgain: false },
  { what: '這兩個都沒改', before: ['3.9.0', ''], now: ['3.9.0', ''], asksAgain: false },
];
for (const { what, before, now, asksAgain } of REASON_CASES) {
  test(`強制更新的原因${asksAgain ? '沒有寫時再問一次' : '不用多問'}：${what}`, { tag: '@ADM-60' }, async ({ page, mff }) => {
    const admin = await mff.admin();
    const saved = async () => { const c = await admin.do('GET', '/app-config'); return [c.min_app_version, c.force_reason, c.dataset_notice]; };
    await admin.do('PUT', '/app-config', { min_app_version: before[0], force_reason: before[1], dataset_notice: '原本的通知' });
    await enterConsole(page, mff);
    await openTab(page, 'App 版本');
    const fields = [page.getByLabel('最低可用 App 版本'), page.getByLabel('強制更新的原因'), page.getByLabel('通知文字')];
    const typed = [...now, '改過的通知'];
    for (const [i, field] of fields.entries()) await field.fill(typed[i]);
    if (asksAgain) {
      expect(await questionsOnSave(page, 2), '多問一次').toEqual([SURE, NO_REASON]);
      expect(mff.relay.seen.filter((request) => request.method === 'PUT'), '取消就不儲存').toEqual([]);
      for (const [i, field] of fields.entries()) await expect(field, '填的內容都還在').toHaveValue(typed[i]);
    }
    expect(await questionsOnSave(page), '儲存時問的').toEqual(asksAgain ? [SURE, NO_REASON] : [SURE]);
    await expect(page.getByText('已儲存')).toBeVisible();
    expect(await saved()).toEqual([now[0], now[1].trim(), '改過的通知']);
  });
}

test('別人剛改過的設定不會被蓋掉', { tag: '@ADM-44' }, async ({ page, mff, visitor }) => {
  const [admin] = await mff.admins();
  const theirs = await visitor();
  await enterConsole(page, mff);
  await enterConsole(theirs, mff, SECOND);
  const both = [page, theirs];
  for (const each of both) await openTab(each, 'App 版本');
  await theirs.getByLabel('最低可用 App 版本').fill('3.9.0');
  await questionsOnSave(theirs);
  await expect(theirs.getByText('已儲存')).toBeVisible();
  await page.getByLabel('通知文字').fill('請先更新');
  await save(page);
  await expect(page.getByText('已儲存')).toBeVisible();
  expect(await admin.do('GET', '/app-config'), '各改各的').toMatchObject({ min_app_version: '3.9.0', dataset_notice: '請先更新' });

  for (const each of both) await openTab(each, 'App 版本');
  await theirs.getByLabel('通知文字').fill('下週再更新');
  await save(theirs);
  await expect.poll(async () => (await admin.do('GET', '/app-config')).dataset_notice).toBe('下週再更新');
  await page.getByLabel('通知文字').fill('不用更新');
  await page.getByLabel('強制更新的原因').fill('還在打的原因');
  await save(page);
  await expect(page.getByText(/通知文字.*沒有儲存/)).toBeVisible();
  await expect(page.getByLabel('通知文字')).toHaveValue('不用更新');
  await expect(page.getByLabel('強制更新的原因')).toHaveValue('還在打的原因');
  expect(await admin.do('GET', '/app-config'), '改到同一個').toMatchObject({ dataset_notice: '下週再更新', force_reason: '' });
});
