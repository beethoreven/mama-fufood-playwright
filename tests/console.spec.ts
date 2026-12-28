import type { Page } from '@playwright/test';
import { ADMIN, LIN, MEI, SECOND, addAdmin, adding, asked, consoleLink, consoleReady, edit, enterConsole, expect, googleButton, stall, item, kept, logBundle, openReport, openTab, opened, release, row, settle, tab, test, type Tab } from './app.ts';

const home = (page: Page) => page.getByRole('heading', { name: '你的資料只在你手上' });
const TABS: Tab[] = ['公用資料', 'App 版本', '意見回饋', '管理員', '操作紀錄', '系統'];

// ---------------------------------------------------------------- 進入與離開

test('沒登入就打開後台，會回到首頁', { tag: '@ADM-1' }, async ({ page, mff }) => {
  await page.goto(`${mff.site.url}admin.html`);
  await expect(home(page)).toBeVisible();
  await expect(googleButton(page)).toBeVisible();
  await expect(tab(page, '公用資料')).toBeHidden();
});

test('登入狀態作廢後，打開後台會回到首頁；用到一半也一樣', { tag: '@ADM-2' }, async ({ page, mff }) => {
  await enterConsole(page, mff);
  const end = async () => { await mff.sql('DELETE FROM sessions'); await mff.forget(); };
  await end();
  await page.goto(`${mff.site.url}admin.html`);
  await expect(home(page)).toBeVisible();

  await enterConsole(page, mff);
  await end();
  await tab(page, '管理員').click();
  await expect(home(page)).toBeVisible();
  await expect(googleButton(page)).toBeVisible();
});

test('不再是管理員時，打開後台會回到首頁', { tag: '@ADM-2' }, async ({ page, mff }) => {
  await (await mff.admin()).do('POST', '/admins', { email: SECOND });
  await enterConsole(page, mff, SECOND);
  await mff.sql('DELETE FROM admins');
  await mff.forget();
  await page.goto(`${mff.site.url}admin.html`);
  await expect(home(page)).toBeVisible();
  await expect(tab(page, '公用資料')).toBeHidden();
});

test('連不上後端時留在後台、不登出，恢復後直接能用', { tag: '@ADM-3' }, async ({ page, mff }) => {
  await enterConsole(page, mff);
  mff.offline();
  await page.reload();
  await expect(page.getByText('連不上後端')).toBeVisible();
  await expect(page).toHaveURL(/admin\.html$/);

  mff.online();
  await page.reload();
  await expect(consoleReady(page)).toBeVisible();
  await expect(page.getByText(ADMIN)).toBeVisible();
});

test('登出後回到首頁，原本的登入狀態作廢', { tag: ['@ADM-4', '@API-35'] }, async ({ page, mff }) => {
  await enterConsole(page, mff);
  const [token] = await kept(page);
  await page.getByRole('button', { name: '登出', exact: true }).click();
  await expect(home(page)).toBeVisible();
  await expect(googleButton(page)).toBeVisible();
  await page.goto(`${mff.site.url}admin.html`);
  await expect(home(page)).toBeVisible();

  expect((await (await mff.caller(token)).get('/mama-fufood/api/admin/me')).status()).toBe(401);
  expect((await (await mff.caller()).post('/mama-fufood/api/admin/logout')).status(), '沒帶登入狀態的登出').toBe(200);
});

test('連不上後端時，照樣登出這個瀏覽器', { tag: '@ADM-5' }, async ({ page, mff }) => {
  await enterConsole(page, mff);
  mff.offline();
  await page.getByRole('button', { name: '登出', exact: true }).click();
  await expect(home(page)).toBeVisible();
  await expect(googleButton(page)).toBeVisible();
  expect(await kept(page)).toEqual([]);
});

test('按下登出就馬上不是登入狀態，不等後端', { tag: '@ADM-50' }, async ({ page, mff }) => {
  await page.clock.install();
  await enterConsole(page, mff);
  mff.relay.rule = ({ url }) => (url.endsWith('/api/admin/logout') ? 'hang' : undefined);
  await page.getByRole('button', { name: '登出', exact: true }).click();
  expect(await kept(page), '按下去的那一刻').toEqual([]);
  await page.clock.runFor(10_000);
  await expect(home(page)).toBeVisible();
  await expect(googleButton(page)).toBeVisible();
});

test('登出所有裝置：同一個帳號的每個瀏覽器都登出，別人不受影響', { tag: '@ADM-6' }, async ({ page, mff, visitor }) => {
  await (await mff.admin()).do('POST', '/admins', { email: SECOND });
  const [elsewhere, someoneElse] = [await visitor(), await visitor()];
  await enterConsole(page, mff);
  await enterConsole(elsewhere, mff);
  await enterConsole(someoneElse, mff, SECOND);

  await openTab(page, '系統');
  await asked(page, () => page.getByRole('button', { name: '登出所有裝置' }).click());
  await expect(googleButton(page)).toBeVisible();
  await expect(consoleLink(page)).toBeHidden();
  await tab(elsewhere, '管理員').click();
  await expect(googleButton(elsewhere)).toBeVisible();
  await openTab(someoneElse, '管理員');
});

// ---------------------------------------------------------------- 每個分頁都一樣的

test('六個分頁各有自己的內容，同時只顯示一個', { tag: '@ADM-7' }, async ({ page, mff }) => {
  await enterConsole(page, mff);
  const signs: Record<Tab, string> = { 公用資料: '新增到這個分組', 'App 版本': '強制更新的原因', 意見回饋: '個資刪除請求', 管理員: '新增管理員', 操作紀錄: '只能看，不能改或刪', 系統: '重新載入快取' };
  for (const name of [...TABS.slice(1), TABS[0]]) {
    await openTab(page, name);
    for (const other of TABS) await expect(page.getByRole('main').getByText(signs[other]).first(), `在「${name}」看「${other}」的內容`).toBeVisible({ visible: other === name });
  }
});

test('慢的舊回應不會蓋掉新的畫面', { tag: '@ADM-8' }, async ({ page, mff }) => {
  await (await mff.phone(MEI)).sent({ description: '這是建議' });
  await (await mff.phone(LIN)).sent({ kind: 'problem', description: '這是問題' });
  await enterConsole(page, mff);
  await openTab(page, '意見回饋');
  const letGo = stall(mff.relay, (_method, url) => url.includes('kind=suggestion'));
  await page.getByLabel('類型').selectOption('提供建議');
  await page.getByLabel('類型').selectOption('遇到問題');
  await expect(row(page, '這是問題')).toBeVisible();
  await expect(row(page, '這是建議')).toBeHidden();

  const late = page.waitForEvent('requestfinished', (request) => request.url().includes('kind=suggestion'));
  letGo();
  await late;
  await settle(page);
  await expect(row(page, '這是問題')).toBeVisible();
  await expect(row(page, '這是建議')).toBeHidden();
  await expect(page.getByLabel('類型')).toHaveValue('problem');
});

test('失敗時顯示原因，打的文字留著', { tag: '@ADM-9' }, async ({ page, mff }) => {
  await (await mff.phone(MEI)).sent({ description: '要處理的' });
  await enterConsole(page, mff);
  const form = adding(page, '食材');
  await form.name.fill('四個字的');
  await form.emoji.fill('🍚');
  await form.add.click();
  await expect(page.getByText('食材名稱最多 3 個字')).toBeVisible();
  await expect(form.name).toHaveValue('四個字的');
  await expect(form.emoji).toHaveValue('🍚');
  const name = item(page, '食材', 1).name;
  await edit(name, '也太長了');
  await settle(page);
  await expect(page.getByText('食材名稱最多 3 個字')).toBeVisible();
  await expect(name).toHaveValue('也太長了');

  await openTab(page, 'App 版本');
  await page.getByLabel('更新連結').fill('https://example.com/');
  await page.getByLabel('通知文字').fill('請先更新');
  await asked(page, () => page.getByRole('button', { name: '儲存' }).click());
  await expect(page.getByText('更新連結只能是')).toBeVisible();
  await expect(page.getByLabel('更新連結')).toHaveValue('https://example.com/');
  await expect(page.getByLabel('通知文字')).toHaveValue('請先更新');

  await openTab(page, '管理員');
  await addAdmin(page, '不是信箱', '新同事');
  await expect(page.getByText('Email 格式不對')).toBeVisible();
  await expect(page.getByLabel('Email', { exact: true })).toHaveValue('不是信箱');
  await expect(page.getByLabel('備註')).toHaveValue('新同事');

  await openTab(page, '意見回饋');
  const report = await openReport(page, '要處理的');
  const note = '備'.repeat(2001);
  await report.getByRole('textbox').fill(note);
  await report.getByRole('button', { name: '儲存' }).click();
  await expect(page.getByText('2000 字以內')).toBeVisible();
  await expect(report.getByRole('textbox')).toHaveValue(note);
});

test('九個動作會先問一次，取消就什麼都不做', { tag: '@ADM-10' }, async ({ page, mff }) => {
  const admin = await mff.admin();
  await admin.do('POST', '/admins', { email: SECOND });
  const [group, food, unit] = [await admin.group('草稿分組'), await admin.food(1, '草稿'), await admin.unit('草稿')];
  await (await mff.phone(MEI)).sent({ description: '一則意見' });
  await enterConsole(page, mff);
  const writes = () => mff.relay.seen.filter((request) => !['GET', 'OPTIONS'].includes(request.method)).length;
  const before = writes();

  const click = (name: string) => () => page.getByRole('main').getByRole('button', { name, exact: true }).filter({ visible: true }).click();
  const actions: { where: Tab; what: string; ready?: () => Promise<unknown>; act: () => Promise<void> }[] = [
    { where: '公用資料', what: '發布公用資料', act: () => release(page, '副食品清單').publish.click() },
    { where: '公用資料', what: '刪除分組', act: () => item(page, '分組', group).remove.click() },
    { where: '公用資料', what: '刪除食材', act: () => item(page, '食材', food).remove.click() },
    { where: '公用資料', what: '刪除單位', act: () => item(page, '單位', unit).remove.click() },
    { where: 'App 版本', what: '儲存 App 版本設定', act: click('儲存') },
    { where: '意見回饋', what: '刪除一則意見回饋', ready: () => openReport(page, '一則意見'), act: () => opened(page).getByRole('button', { name: '刪除' }).click() },
    { where: '意見回饋', what: '依 Email 刪除意見回饋', ready: () => page.getByPlaceholder('email@example.com').fill(MEI), act: click('全部刪除') },
    { where: '管理員', what: '移除管理員', act: click('移除') },
    { where: '系統', what: '登出所有裝置', act: click('登出所有裝置') },
  ];
  for (const { where, what, ready, act } of actions) {
    await openTab(page, where);
    await ready?.();
    expect(await asked(page, act, '取消'), what).toBeTruthy();
    await settle(page);
    expect(writes(), `${what}：取消後沒有送出修改`).toBe(before);
  }
});

test.describe('瀏覽器在紐約', () => {
  test.use({ timezoneId: 'America/New_York' });
  test('時間一律是台北時間', { tag: '@ADM-11' }, async ({ page, mff }) => {
    const day = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
    const next = new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10);
    await mff.stored({ description: '下午收到的', received_at: `${day}T08:22:00Z` });
    await mff.stored({ description: '半夜收到的', received_at: `${day}T20:30:00Z` });
    await enterConsole(page, mff);
    await openTab(page, '意見回饋');
    await expect(row(page, '下午收到的')).toContainText(`${day} 16:22 GMT+8`);
    await expect(row(page, '半夜收到的')).toContainText(`${next} 04:30 GMT+8`);
    await expect(await openReport(page, '半夜收到的')).toContainText(`${next} 04:30 GMT+8`);
  });
});

test('別人寫的內容只當文字顯示', { tag: '@ADM-12' }, async ({ page, mff }) => {
  const evil = '<img src=x onerror=window.hacked=1><b>粗</b>';
  const script = '"><script>window.hacked=1</script>';
  const admin = await mff.admin();
  await admin.do('POST', '/admins', { email: SECOND, note: evil });
  const [group, food, unit] = [await admin.group('"<hr>', '<'), await admin.food(1, '<b>', '"'), await admin.unit('<hr>')];
  await admin.do('PUT', '/app-config', { force_reason: script, dataset_notice: evil });
  await (await mff.phone(MEI)).sent({
    kind: 'problem', description: `${evil}描述${script}`, device_model: evil, os_version: script, snapshot: { [evil]: script },
    attachment: logBundle({ logs: [{ t: evil, lv: script, c: evil, more: script }], logcat: evil, exit_reasons: [evil], native_crash: script }),
  });
  await enterConsole(page, mff);
  const clean = async (where: string) => {
    await settle(page);
    expect(await page.evaluate(() => 'hacked' in window), `${where}：沒有執行`).toBe(false);
    expect(await page.getByRole('main').locator('img, b, hr, script').count(), `${where}：沒有變成元素`).toBe(0);
  };
  await expect(item(page, '分組', group).name).toHaveValue('"<hr>');
  await expect(item(page, '分組', group).emoji).toHaveValue('<');
  await expect(item(page, '食材', food).name).toHaveValue('<b>');
  await expect(item(page, '食材', food).emoji).toHaveValue('"');
  await expect(item(page, '食材', food).group.getByRole('option').last()).toHaveText('< "<hr>');
  await expect(item(page, '單位', unit).name).toHaveValue('<hr>');
  await clean('公用資料');
  await openTab(page, 'App 版本');
  await expect(page.getByLabel('強制更新的原因')).toHaveValue(script);
  await expect(page.getByLabel('通知文字')).toHaveValue(evil);
  await clean('App 版本');
  await openTab(page, '意見回饋');
  await expect(row(page, '描述')).toContainText(evil);
  const report = await openReport(page, '描述');
  await expect(report).toContainText(`${evil}描述${script}`);
  await report.getByRole('textbox').fill(script);
  await report.getByRole('button', { name: '儲存' }).click();
  await expect(page.getByText('已儲存')).toBeVisible();
  await expect((await openReport(page, '描述')).getByRole('textbox')).toHaveValue(script);
  await clean('意見回饋');
  await openTab(page, '管理員');
  await expect(row(page, SECOND)).toContainText(evil);
  await clean('管理員');
  await openTab(page, '操作紀錄');
  await clean('操作紀錄');
});

test('每個欄位都有名稱', { tag: '@ADM-13' }, async ({ page, mff }) => {
  await (await mff.phone(MEI)).sent({ description: '一則意見' });
  await enterConsole(page, mff);
  const unnamed: string[] = [];
  for (const name of [...TABS.slice(1), TABS[0]]) {
    await openTab(page, name);
    if (name === '意見回饋') await openReport(page, '一則意見');
    // 欄位裡的提示字一打字就不見，不算名稱。
    unnamed.push(...await page.getByRole('main').locator('input, select, textarea').filter({ visible: true }).evaluateAll((fields, where) => (fields as HTMLInputElement[])
      .filter((field) => !([...(field.labels ?? [])].map((label) => label.textContent).join('') || field.getAttribute('aria-label') || '').trim())
      .map((field) => `${where}：${field.outerHTML.slice(0, 90)}`), name));
  }
  expect(unnamed).toEqual([]);
});

test('窄的螢幕每一列排成一塊，不用左右捲動，每一欄都看得到', { tag: '@ADM-13' }, async ({ page, mff }) => {
  const admin = await mff.admin();
  // 中間沒有可以換行的地方。登入的也是這個帳號，頁首會寫出來。
  const address = `${'verylongname'.repeat(4)}@example.com`;
  await admin.do('POST', '/admins', { email: address, note: '備註'.repeat(30) });
  for (const add of [admin.group('最長六個字的'), admin.food(1, '長名稱'), admin.unit('四個字的')]) await add;
  await (await mff.phone(MEI)).sent({ description: `沒有空白的長字串${'x'.repeat(200)}`, device_model: 'Model-'.repeat(12) });
  await enterConsole(page, mff, address);
  const main = page.getByRole('main');
  const seen = (text: string) => main.getByText(text).filter({ visible: true }).first();
  const wants: [Tab, string[]][] = [
    ['App 版本', []],
    ['意見回饋', ['提供建議', '新的', '沒有空白的長字串', '3.10.0', 'Model-', 'GMT+8']],
    ['管理員', [address, '備註備註', '移除', '環境變數設定']],
    ['操作紀錄', [ADMIN, '新增管理員', address, '成功', 'GMT+8']],
    ['系統', []],
    ['公用資料', ['排序', '停用', '預設', '已發布', '刪除']],
  ];
  const titles = main.getByRole('columnheader').filter({ visible: true });
  await openTab(page, '管理員');
  await page.setViewportSize({ width: 881, height: 800 });
  await expect(titles, '881：還是表格').toHaveCount(3);
  for (const width of [880, 360]) {
    await page.setViewportSize({ width, height: 800 });
    for (const [name, texts] of wants) {
      await openTab(page, name);
      await expect(titles, `${width}：${name}每一列排成一塊`).toHaveCount(0);
      for (const text of texts) await expect(seen(text), `${width}：${name}的「${text}」`).toBeVisible();
      if (name === '公用資料') {
        for (const field of ['名稱', '圖示', '排序', '分組', '停用', '預設']) await expect(main.getByLabel(field, { exact: true }).first(), `${width}：${field}的欄位`).toBeVisible();
        await expect(main.getByText('分組', { exact: true }).filter({ visible: true }).nth(1), `${width}：食材的分組旁邊寫出名稱`).toBeVisible();
      }
      if (name === '意見回饋') {
        await seen('沒有空白的長字串').click();
        await expect(opened(page)).toBeVisible();
      }
      const wide = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll('main, main *')]
        .filter((e) => e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0 && (e === document.documentElement || ['auto', 'scroll'].includes(getComputedStyle(e).overflowX)))
        .map((e) => `${e.tagName}.${e.className} ${e.scrollWidth} > ${e.clientWidth}`));
      expect.soft(wide, `${width}：${name}要左右捲動的地方`).toEqual([]);
    }
  }
});

test('快取沒有跟著更新時要說明，重新載入後 App 拿到新的', { tag: '@ADM-14' }, async ({ page, mff }) => {
  const phone = await mff.phone(MEI);
  const website = 'https://mama-fufood.github.io/mama-fufood-web/';
  await (await mff.admin()).do('PATCH', '/units/2', { name: 'ml' });
  const old = await phone.checked();
  await enterConsole(page, mff);
  await mff.cache(false);
  const stale = /快取還沒更新.*「系統」重新載入/;
  await asked(page, () => release(page, '單位').publish.click());
  await expect(page.getByText(/已發布/).and(page.getByText(stale))).toBeVisible();
  await openTab(page, 'App 版本');
  await page.getByLabel('更新連結').fill(website);
  await asked(page, () => page.getByRole('button', { name: '儲存' }).click());
  await expect(page.getByText(/已儲存/).and(page.getByText(stale))).toBeVisible();
  const still = await phone.checked();
  expect(still.update_url).toBe('');
  expect(still.datasets.units).toEqual(old.datasets.units);

  await mff.cache(true);
  await openTab(page, '系統');
  await page.getByRole('button', { name: '重新載入快取' }).click();
  await expect(page.getByText('已重新載入')).toBeVisible();
  const fresh = await phone.checked();
  expect(fresh.update_url).toBe(website);
  expect(fresh.datasets.units.version > old.datasets.units.version).toBe(true);
  expect(fresh.datasets.units.content.units[1].name).toBe('ml');
});
