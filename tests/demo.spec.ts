import type { Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { ADMIN, asked, consoleLink, expect, googleButton, settle, signIn, test } from './app.ts';
import { WEB_DIR } from './service.ts';

/** 兩種語言的示範版，畫面上的字不一樣，做的事一樣。 */
const DEMOS = [
  {
    language: '中文', folder: 'demo/', enter: '不用 Google 帳號直接進入', console: '管理後台', leave: '登出', notice: 'demo版本不會更新正式資料',
    name: '名稱', disabled: '停用', addUnit: '新增單位', unitName: '單位名稱', save: '儲存', remove: '刪除',
    tabs: { 公用資料: '新增到這個分組', 'App 版本': '最低可用 App 版本', 意見回饋: '個資刪除請求', 管理員: 'helper@example.com', 操作紀錄: '只能看，不能改或刪', 系統: '重新載入快取' },
  },
  {
    language: '英文', folder: 'demo-en/', enter: 'Enter without a Google account', console: 'Admin console', leave: 'Sign out', notice: 'The demo does not update production data',
    name: 'Name', disabled: 'Disabled', addUnit: 'Add unit', unitName: 'Unit name', save: 'Save', remove: 'Delete',
    tabs: { 'Shared data': 'Add to this group', 'App version': 'Minimum App version', Feedback: 'Personal data deletion request', Admins: 'helper@example.com', 'Activity log': 'read-only', System: 'Reload cache' },
  },
];
type Demo = (typeof DEMOS)[number];

const enter = (page: Page, demo: Demo) => page.getByRole('button', { name: demo.enter });
const toConsole = (page: Page, demo: Demo) => page.getByRole('link', { name: demo.console });
const leave = (page: Page, demo: Demo) => page.getByRole('button', { name: demo.leave, exact: true });

async function openDemo(page: Page, url: string, demo: Demo): Promise<void> {
  await page.goto(url + demo.folder);
  await enter(page, demo).click();
  await toConsole(page, demo).click();
  await expect(leave(page, demo)).toBeVisible();
}

const open = (page: Page, tab: string) => page.getByRole('button', { name: tab, exact: true }).click();
const signOf = (page: Page, sign: string) => page.getByRole('main').getByText(sign).filter({ visible: true }).first();

async function eachTab(page: Page, demo: Demo): Promise<void> {
  for (const [tab, sign] of Object.entries(demo.tabs)) {
    await open(page, tab);
    await expect(signOf(page, sign), tab).toBeVisible();
  }
}

for (const demo of DEMOS) {
  test(`${demo.language}示範版：不用 Google 帳號就能進後台，六個分頁都打得開`, { tag: '@DEMO-1' }, async ({ page, mff }) => {
    await page.goto(mff.site.url + demo.folder);
    await expect(toConsole(page, demo)).toBeHidden();
    await enter(page, demo).click();
    await expect(toConsole(page, demo)).toBeVisible();
    await expect(enter(page, demo)).toBeHidden();
    await toConsole(page, demo).click();
    await eachTab(page, demo);
  });

  test(`${demo.language}示範版：一個請求都不送到後端`, { tag: '@DEMO-2' }, async ({ page, mff }) => {
    await page.goto(mff.site.url + demo.folder);
    await signIn(page, 'visitor@example.com');
    await expect(page.getByText('visitor@example.com')).toBeVisible();
    await toConsole(page, demo).click();
    await eachTab(page, demo);
    await open(page, Object.keys(demo.tabs)[0]);
    await page.getByRole('main').getByLabel(demo.name, { exact: true }).first().fill('改過');
    await page.keyboard.press('Tab');
    await expect(page.getByText(demo.notice)).toBeVisible();
    expect(mff.relay.seen).toEqual([]);
    expect(mff.site.seen.filter((request) => request.method !== 'GET' || request.url.includes('visitor')), '登入的憑證與 Email 也沒有送給網站').toEqual([]);
  });

  test(`${demo.language}示範版：修改只跳提示，不改資料`, { tag: '@DEMO-3' }, async ({ page, mff }) => {
    await openDemo(page, mff.site.url, demo);
    const main = page.getByRole('main');
    const [data, version, feedback] = Object.keys(demo.tabs);
    const names = () => main.getByLabel(demo.name, { exact: true }).evaluateAll((fields) => fields.map((field) => (field as HTMLInputElement).value));
    const reports = main.getByRole('row').filter({ has: page.getByRole('cell') }).filter({ visible: true });
    await expect(signOf(page, demo.tabs[data as keyof typeof demo.tabs]!)).toBeVisible();
    const before = await names();
    expect(before.length).toBeGreaterThan(16);

    const refused = async (what: string, act: () => Promise<unknown>) => {
      await act();
      const notice = page.getByText(demo.notice, { exact: true });
      await expect(notice, what).toBeVisible();
      await notice.evaluate((element) => element.remove());
      await settle(page);
    };
    await refused('改名稱', async () => { await main.getByLabel(demo.name, { exact: true }).first().fill('改過'); await page.keyboard.press('Tab'); });
    await refused('停用', () => main.getByLabel(demo.disabled).first().click());
    await refused('新增單位', async () => { await main.getByLabel(demo.unitName).fill('新單位'); await main.getByRole('button', { name: demo.addUnit }).click(); });
    await open(page, version);
    await refused('儲存 App 版本', () => asked(page, () => main.getByRole('button', { name: demo.save, exact: true }).filter({ visible: true }).click()));
    await open(page, feedback);
    await expect(reports).toHaveCount(3);
    await reports.first().click();
    await refused('刪除意見回饋', () => asked(page, () => main.getByRole('button', { name: demo.remove, exact: true }).filter({ visible: true }).click()));

    await page.reload();
    await expect(signOf(page, demo.tabs[data as keyof typeof demo.tabs]!)).toBeVisible();
    expect(await names()).toEqual(before);
    await expect(main.getByLabel(demo.disabled).first()).not.toBeChecked();
    await open(page, feedback);
    await expect(reports).toHaveCount(3);
  });

  test(`${demo.language}示範版：跟正式版的登入狀態互不影響`, { tag: '@DEMO-4' }, async ({ page, context, mff }) => {
    await page.goto(mff.site.url);
    await signIn(page, ADMIN);
    await expect(page.getByText(ADMIN)).toBeVisible();

    const other = await context.newPage();
    await other.goto(mff.site.url + demo.folder);
    await expect(enter(other, demo), '示範版還沒有登入').toBeVisible();
    await expect(toConsole(other, demo)).toBeHidden();
    await openDemo(other, mff.site.url, demo);
    await leave(other, demo).click();
    await expect(enter(other, demo)).toBeVisible();
    await page.reload();
    await expect(page.getByText(ADMIN), '示範版登出之後').toBeVisible();

    await openDemo(other, mff.site.url, demo);
    await consoleLink(page).click();
    await page.getByRole('button', { name: '登出', exact: true }).click();
    await expect(googleButton(page)).toBeVisible();
    await other.reload();
    await expect(leave(other, demo), '正式版登出之後').toBeVisible();
  });

  test(`${demo.language}示範版：重新整理後還在，按登出才登出`, { tag: '@DEMO-5' }, async ({ page, mff }) => {
    await openDemo(page, mff.site.url, demo);
    await page.reload();
    await expect(leave(page, demo)).toBeVisible();
    await page.goto(mff.site.url + demo.folder);
    await expect(toConsole(page, demo)).toBeVisible();
    await toConsole(page, demo).click();
    await leave(page, demo).click();
    await expect(enter(page, demo)).toBeVisible();
    await page.goto(`${mff.site.url}${demo.folder}admin.html`);
    await expect(enter(page, demo)).toBeVisible();
  });
}

test('示範版的檔案跟著正式版重新產生，英文版沒有留下中文', { tag: '@DEMO-6' }, async () => {
  const check = spawnSync('python3', ['demo/tools/build.py', '--check'], { cwd: WEB_DIR, encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  expect(check.status, check.stdout + check.stderr).toBe(0);
});
