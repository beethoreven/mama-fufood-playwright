import { ADMIN, EXPIRED, OUTSIDER, SECOND, consoleLink, consoleReady, expect, googleButton, kept, signIn, test } from './app.ts';
import { FAKE_GOOGLE } from './service.ts';

test('不是管理員的帳號登入，沒有任何作用', { tag: '@WEB-14' }, async ({ page, mff }) => {
  await page.goto(mff.site.url);
  await signIn(page, OUTSIDER);
  await expect(page.getByText('已登入。這個帳號不是管理員。要看自己的紀錄，請按「看我的紀錄」。')).toBeVisible();
  await expect(consoleLink(page)).toBeHidden();
  expect(await kept(page)).toEqual([]);

  await page.reload();
  await expect(googleButton(page)).toBeVisible();
  await expect(consoleLink(page)).toBeHidden();
});

test('管理員登入後出現管理後台', { tag: '@WEB-15' }, async ({ page, mff }) => {
  await page.goto(mff.site.url);
  await expect(consoleLink(page)).toBeHidden();
  await signIn(page, ADMIN);
  await expect(consoleLink(page)).toBeVisible();
  await expect(page.getByText(ADMIN)).toBeVisible();
  await expect(googleButton(page)).toBeHidden();
});

test('重新整理、關掉分頁、重開瀏覽器，都還是登入狀態', { tag: '@WEB-16' }, async ({ playwright, mff, launchOptions }, testInfo) => {
  // 真的關掉整個瀏覽器，再用同一份瀏覽器資料打開。
  const open = () => playwright.chromium.launchPersistentContext(testInfo.outputPath('browser'), launchOptions);
  const first = await open();
  let page = first.pages()[0];
  await page.goto(mff.site.url);
  await signIn(page, ADMIN);
  await expect(consoleLink(page)).toBeVisible();

  await page.reload();
  await expect(page.getByText(ADMIN)).toBeVisible();
  await expect(googleButton(page)).toBeHidden();

  const another = await first.newPage();
  await page.close();
  await another.goto(mff.site.url);
  await expect(another.getByText(ADMIN)).toBeVisible();
  await expect(googleButton(another)).toBeHidden();
  await first.close();

  const second = await open();
  page = second.pages()[0];
  await page.goto(mff.site.url);
  await expect(page.getByText(ADMIN)).toBeVisible();
  await expect(googleButton(page)).toBeHidden();
  await consoleLink(page).click();
  await expect(consoleReady(page)).toBeVisible();
  await second.close();
});

test('有登入狀態時不等後端就顯示管理後台，連不上也不登出', { tag: '@WEB-17' }, async ({ page, mff }) => {
  await page.goto(mff.site.url);
  await signIn(page, ADMIN);
  await expect(consoleLink(page)).toBeVisible();

  mff.relay.rule = () => 'hang';
  await page.reload();
  await expect(consoleLink(page)).toBeVisible();
  await expect(googleButton(page)).toBeHidden();

  mff.relay.rule = () => undefined;
  mff.offline();
  const failed = page.waitForEvent('requestfailed', (request) => request.url().startsWith(mff.relay.origin));
  await page.reload();
  await failed;
  await expect(consoleLink(page)).toBeVisible();
  await expect(googleButton(page)).toBeHidden();

  mff.online();
  await consoleLink(page).click();
  await expect(consoleReady(page)).toBeVisible();
});

test('登入狀態無效或不是管理員時，收起管理後台', { tag: '@WEB-18' }, async ({ page, mff, visitor }) => {
  await page.goto(mff.site.url);
  await signIn(page, ADMIN);
  await expect(consoleLink(page)).toBeVisible();
  await mff.sql('DELETE FROM sessions');
  await mff.forget();
  await page.reload();
  await expect(googleButton(page)).toBeVisible();
  await expect(consoleLink(page)).toBeHidden();
  expect(await kept(page), '401 清掉登入狀態').toEqual([]);

  await (await mff.admin()).do('POST', '/admins', { email: SECOND });
  const other = await visitor();
  await other.goto(mff.site.url);
  await signIn(other, SECOND);
  await expect(consoleLink(other)).toBeVisible();
  await mff.sql('DELETE FROM admins');
  await mff.forget();
  await other.reload();
  await expect(googleButton(other)).toBeVisible();
  await expect(consoleLink(other)).toBeHidden();
  expect(await kept(other), '403 不清掉登入狀態').toHaveLength(1);
});

test('慢回來的舊 401 不會清掉新的登入', { tag: '@WEB-19' }, async ({ page, context, mff }) => {
  await page.goto(mff.site.url);
  await signIn(page, ADMIN);
  await expect(page.getByText(ADMIN), '後端已經確認過這次登入').toBeVisible();
  await mff.sql('DELETE FROM sessions');
  await mff.forget();

  // 只擋分頁一。在中繼站擋的話，兩個分頁問的是同一個網址，瀏覽器會讓分頁二排在後面等。
  let release!: () => void;
  const released = new Promise<void>((done) => { release = done; });
  await page.route('**/api/admin/me', async (route) => { await released; await route.continue(); });
  await page.reload();
  await expect(consoleLink(page)).toBeVisible();

  const second = await context.newPage();
  await second.goto(mff.site.url);
  await signIn(second, ADMIN);
  await expect(second.getByText(ADMIN)).toBeVisible();

  release();
  await expect(googleButton(page), '分頁一收到 401').toBeVisible();
  await second.reload();
  await expect(second.getByText(ADMIN)).toBeVisible();
  await expect(googleButton(second)).toBeHidden();
});

for (const { how, email, why, offline } of [
  { how: '不是管理員', email: OUTSIDER, why: '這個帳號不是管理員', offline: false },
  { how: '憑證無效', email: EXPIRED, why: 'Google 憑證無效', offline: false },
  { how: '連不上後端', email: ADMIN, why: '連不上後端', offline: true },
]) {
  test(`登入沒有成功，不影響另一個分頁的登入狀態：${how}`, { tag: '@WEB-26' }, async ({ page, context, mff }) => {
    await page.goto(mff.site.url);
    await expect(googleButton(page)).toBeVisible();
    const second = await context.newPage();
    await second.goto(mff.site.url);
    await signIn(second, ADMIN);
    await expect(second.getByText(ADMIN)).toBeVisible();

    if (offline) mff.offline();
    await signIn(page, email);
    await expect(page.getByText(why)).toBeVisible();
    mff.online();
    await second.reload();
    await expect(second.getByText(ADMIN)).toBeVisible();
    await expect(googleButton(second)).toBeHidden();
  });
}

test('後端一直不回應：最多等 75 秒', { tag: '@WEB-20' }, async ({ page, mff }) => {
  await page.clock.install();
  await page.goto(mff.site.url);
  mff.relay.rule = () => 'hang';
  await signIn(page, ADMIN);
  const waiting = page.getByText('後端可能正在喚醒');
  const gaveUp = page.getByText('連不上後端（可能正在喚醒，請等一下再試）');
  await expect(waiting).toBeVisible();
  await page.clock.runFor(70_000);
  await expect(waiting).toBeVisible();
  await expect(gaveUp).toBeHidden();
  await page.clock.runFor(6_000);
  await expect(gaveUp).toBeVisible();
});

test('沒有用戶端 ID 時不載入 Google 登入', { tag: '@WEB-21' }, async ({ page, mff }) => {
  mff.site.config = { googleClientId: '' };
  await page.goto(mff.site.url, { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: '你的資料只在你手上' })).toBeVisible();
  await expect(googleButton(page)).toBeHidden();
  expect(mff.site.googleLoads).toBe(0);
});

test('Google 登入元件載入失敗時說明，其他內容照常', { tag: '@WEB-22' }, async ({ page, mff }) => {
  mff.site.rule = ({ url }) => (url.includes(FAKE_GOOGLE) ? 'drop' : undefined);
  await page.goto(mff.site.url);
  await expect(page.getByText('無法載入 Google 登入元件（不影響瀏覽網站）。')).toBeVisible();
  await expect(page.getByRole('heading', { name: '你的資料只在你手上' })).toBeVisible();
  await page.getByRole('button', { name: '使用者條款' }).click();
  await expect(page.getByRole('heading', { name: '一、本 App 是什麼' })).toBeVisible();
});
