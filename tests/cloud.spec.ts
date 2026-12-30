import type { Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { LIN, MEI, agree, carryOn, cloudFile, cloudMedia, expect, googleWindow, kept, openCloud, test, type Json, type Mff } from './app.ts';
import { FAKE_GOOGLE, type CloudFile } from './service.ts';

// ---------------------------------------------------------------- 雲端裡的東西，跟 App 上傳的一樣

const DAY = Date.parse('2026-12-10T04:00:00Z'); // 台北時間 12:00

/** 寶寶清單。 */
const babies = (...names: string[]): CloudFile => cloudFile('mff_babies.json', { babies: names.map((name, i) => ({ seq: i + 1, name, created_at: DAY, updated_at: DAY, deleted: false })) });
/** 一筆紀錄。at：第幾分鐘改的，越大越新；d 是 2025 年 3 月的哪一天，時間是台北時間。 */
function record({ at = 0, baby = 1, d = 5, day = `2025-03-${String(d).padStart(2, '0')}`, clock = '09:30', food = 1, id = randomUUID(), props = {}, ...change }: Json & { at?: number; baby?: number; d?: number; day?: string; clock?: string; food?: number; id?: string; props?: Record<string, string> } = {}): CloudFile {
  const updated = DAY + at * 60_000;
  return cloudFile(`mff_rec_${id}.json`, {
    id, time: new Date(Date.parse(`${day}T${clock}:00+08:00`)).toISOString().replace('.000', ''), tz_offset: '+08:00', food_id: food, prepared_amount: 30, prepared_unit_id: 1, eaten_amount: 25.5, eaten_unit_id: 1,
    allergy: null, reaction: null, digestive: null, note: '', photos: [], created_at: new Date(DAY).toISOString(), updated_at: new Date(updated).toISOString(), baby_seq: baby, deleted: false, ...change,
  }, { u: String(updated), d: '0', b: String(baby), ...props });
}
const PHOTO = '11111111-2222-4333-8444-555555555555';

/** 月曆上 2025 年 3 月的某一天。 */
const cell = (page: Page, d: number) => page.getByRole('link', { name: new RegExp(`^2025/03/${String(d).padStart(2, '0')}（`) });
const entry = (page: Page) => page.getByRole('region', { name: '一天的紀錄' });
const found = (page: Page) => page.locator('#found');
/** 讀過哪些檔案的內容，照順序。 */
const reads = (mff: Mff): string[] => mff.drive.seen.filter((r) => r.url.includes('alt=media')).map((r) => /files\/([^?]+)/.exec(r.url)![1]);

// ---------------------------------------------------------------- 登入

test('首頁有「看我的紀錄」，不用先登入，後端不在線上也能看', { tag: ['@WEB-28', '@WEB-29', '@WEB-47'] }, async ({ page, mff }) => {
  mff.offline();
  mff.drive.accounts[MEI] = [babies('小寶'), record({ note: '吃得很開心' })];
  await page.goto(mff.site.url);
  await page.getByRole('link', { name: '看我的紀錄' }).click();
  await expect(page).toHaveURL(`${mff.site.url}cloud.html`);
  await expect(page.getByText('只能看，不能改')).toBeVisible();
  await expect(page.getByText('內容不經過我們的伺服器')).toBeVisible();
  await page.getByRole('button', { name: '用 Google 登入' }).click();
  await agree(page, MEI);
  await cell(page, 5).click();
  await expect(entry(page).getByText('吃得很開心')).toBeVisible();
  await expect(entry(page).getByRole('heading', { name: '09:30　🥣 十倍粥' }), '名稱用網站內建的').toBeVisible();
  await expect(page.getByText('本 App 僅供記錄與參考，非基於醫學知識做的判斷。寶寶有任何反應，請諮詢醫師。')).toBeVisible();
});

test('登入沒有完成時說明原因，可以再按一次', { tag: '@WEB-30' }, async ({ page, mff }) => {
  mff.drive.accounts[MEI] = [babies('小寶'), record()];
  const button = page.getByRole('button', { name: '用 Google 登入' });
  mff.site.rule = ({ url }) => (url.includes(FAKE_GOOGLE) ? 'drop' : undefined);
  await page.goto(`${mff.site.url}cloud.html`);
  await expect(page.getByText('無法載入 Google 的登入元件')).toBeVisible();
  mff.site.rule = () => undefined;

  await button.click();
  await googleWindow(page).getByRole('button', { name: '關掉視窗' }).click();
  await expect(page.getByText('Google 的視窗關掉了，還沒有登入。')).toBeVisible();

  await page.evaluate(() => { Object.assign(window, { google_window: 'blocked' }); });
  await button.click();
  await expect(page.getByText('瀏覽器擋下了 Google 的視窗')).toBeVisible();
  await page.evaluate(() => { Object.assign(window, { google_window: undefined }); });

  for (const scope of ['drive.appdata', 'drive.file']) {
    await button.click();
    await agree(page, MEI, scope);
    await expect(page.getByText('兩個權限都要勾選')).toBeVisible();
    expect(await kept(page)).toEqual([]);
  }
  await button.click();
  await agree(page, MEI);
  await expect(cell(page, 5)).toBeVisible();
});


test('一小時內重新整理、關掉分頁、重開瀏覽器，都直接顯示內容', { tag: '@WEB-31' }, async ({ playwright, mff, launchOptions }, testInfo) => {
  mff.drive.accounts[MEI] = [babies('小寶'), record()];
  const open = () => playwright.chromium.launchPersistentContext(testInfo.outputPath('browser'), launchOptions);
  const first = await open();
  let page = first.pages()[0];
  await openCloud(page, mff.site);
  await page.reload();
  await expect(cell(page, 5)).toBeVisible();
  const another = await first.newPage();
  await page.close();
  await another.goto(`${mff.site.url}cloud.html`);
  await expect(cell(another, 5)).toBeVisible();
  await first.close();

  const second = await open();
  page = second.pages()[0];
  await page.goto(`${mff.site.url}cloud.html`);
  await expect(cell(page, 5)).toBeVisible();
  await expect(page.getByRole('button', { name: '用 Google 登入' })).toBeHidden();
  await second.close();
});


test('滿一小時後還記得是誰，按一下「繼續」就接著讀', { tag: '@WEB-32' }, async ({ page, mff }) => {
  mff.drive.accounts[MEI] = [babies('小寶'), record({ photos: [PHOTO] }), cloudMedia(`${PHOTO}.jpg`)];
  await page.clock.install();
  await openCloud(page, mff.site);
  await expect(cell(page, 5)).toBeVisible();

  // 時間到了：重新整理也還記得帳號，不會變回沒登入。
  await page.clock.fastForward('01:00:00');
  await page.reload();
  await expect(carryOn(page)).toBeVisible();
  await expect(page.locator('#who')).toHaveText(MEI);
  await expect(page.getByRole('button', { name: '用 Google 登入' })).toBeHidden();
  await carryOn(page).click();
  await expect(cell(page, 5)).toBeVisible();
  await expect(googleWindow(page), '不用重選帳號').toBeHidden();
  await expect(carryOn(page)).toBeHidden();

  // 看到一半 Google 說授權無效：已經顯示的留著，繼續之後圖片自己接著載入。
  mff.drive.endTokens();
  await cell(page, 5).click();
  await expect(entry(page).getByText('按上面的「繼續」就會接著載入')).toBeVisible();
  await expect(cell(page, 5)).toBeVisible();
  await carryOn(page).click();
  await expect(entry(page).locator('img')).toBeVisible();
});


test('登出後不留下任何東西，其他分頁也一起登出', { tag: '@WEB-33' }, async ({ page, context, mff }) => {
  mff.drive.accounts[MEI] = [babies('小寶'), record()];
  await openCloud(page, mff.site);
  await cell(page, 5).click();
  const second = await context.newPage();
  await second.goto(`${mff.site.url}cloud.html`);
  await expect(cell(second, 5)).toBeVisible();

  await page.getByRole('button', { name: '登出' }).click();
  for (const tab of [page, second]) {
    await expect(tab.getByRole('button', { name: '用 Google 登入' })).toBeVisible();
    await expect(tab.getByText('小寶')).toHaveCount(0);
    await expect(tab.getByText(MEI)).toHaveCount(0);
  }
  await expect(page, '網址也不留下是哪一天').toHaveURL(`${mff.site.url}cloud.html`);
  expect(await kept(page)).toEqual([]);
});


test('「繼續」時選了別的帳號，就改讀新的帳號', { tag: '@WEB-34' }, async ({ page, mff }) => {
  mff.drive.accounts[MEI] = [babies('小美的寶寶'), record()];
  mff.drive.accounts[LIN] = [babies('小林的寶寶'), record()];
  await page.addInitScript(() => { Object.assign(window, { google_window: 'choose' }); });
  await openCloud(page, mff.site);
  await expect(page.getByRole('button', { name: '小美的寶寶' })).toBeVisible();
  mff.drive.endTokens();
  await page.reload();
  await carryOn(page).click();
  await agree(page, LIN);
  await expect(page.getByRole('button', { name: '小林的寶寶' })).toBeVisible();
  await expect(page.getByText('小美的寶寶')).toHaveCount(0);
  await expect(page.locator('#who')).toHaveText(LIN);
});

// ---------------------------------------------------------------- 只讀取，也不留下內容


// ---------------------------------------------------------------- 只讀取，也不留下內容

test('對雲端硬碟只送讀取的請求，讀到的內容不存進瀏覽器', { tag: ['@WEB-35', '@WEB-36'] }, async ({ page, mff }) => {
  mff.drive.accounts[MEI] = [babies('秘密的名字'), record({ note: '秘密的備註', photos: [PHOTO] }), cloudMedia(`${PHOTO}.jpg`)];
  await openCloud(page, mff.site);
  await cell(page, 5).click();
  await entry(page).getByRole('button', { name: '照片，點開放大' }).click();
  await expect(page.getByRole('dialog', { name: '圖片' })).toBeVisible();
  expect(reads(mff)).toHaveLength(3);
  expect([...new Set(mff.drive.seen.map((r) => r.method))]).toEqual(['GET']);
  const stored = await page.evaluate(async () => ({ databases: (await indexedDB.databases()).length, caches: (await caches.keys()).length, keys: Object.keys(localStorage) }));
  expect(stored).toEqual({ databases: 0, caches: 0, keys: ['mff_cloud'] });
  expect((await kept(page)).join()).not.toContain('秘密');
  expect(mff.relay.seen.map((r) => `${r.method} ${r.url} ${r.headers.authorization ?? ''}${r.body}`.trim()), '向後端要名稱時不帶任何資料').toEqual(['GET /mama-fufood/api/v1/datasets']);
});

// ---------------------------------------------------------------- 讀了什麼

test('寫出雲端有幾筆、最後一次修改的時間；沒有備份時說明', { tag: '@WEB-37' }, async ({ page, mff }) => {
  mff.drive.accounts[MEI] = [babies('小寶'), record({ at: 1 }), record({ at: 5, d: 6 }), record({ at: 9, deleted: true, props: { d: '1' } })];
  await openCloud(page, mff.site);
  await expect(found(page)).toHaveText('雲端有 2 筆紀錄，最後一次修改 2026/12/10 12:05。');
  await page.getByRole('button', { name: '登出' }).click();
  await page.getByRole('button', { name: '用 Google 登入' }).click();
  await agree(page, LIN);
  await expect(page.getByText('這個帳號的雲端硬碟裡沒有紀錄的備份。')).toBeVisible();
  await expect(page.getByText('在手機 App 的設定打開「紀錄與雲端同步」')).toBeVisible();
});

test('正在看的寶寶先讀，再來是最近改過的，邊讀邊顯示', { tag: '@WEB-38' }, async ({ page, mff }) => {
  const second = Array.from({ length: 5 }, (_, i) => record({ baby: 2, at: i, d: i + 1 })), first = Array.from({ length: 40 }, (_, i) => record({ baby: 1, at: 100 + i, d: (i % 28) + 1 }));
  mff.drive.accounts[MEI] = [babies('大寶', '二寶'), ...first, ...second];
  mff.drive.page = 15; // 清單分成好幾頁
  await openCloud(page, mff.site);
  await expect(found(page)).toHaveText(/^雲端有 45 筆紀錄，最後一次修改 [^，。]+。$/);
  mff.drive.seen = [];
  await page.goto(`${mff.site.url}cloud.html#day/2/2025-03-03`);
  await page.reload();
  await expect(entry(page).getByRole('heading', { name: '2025/03/03（一）' })).toBeVisible();
  await expect(entry(page).getByText('食用量')).toBeVisible();
  await expect(found(page)).toHaveText(/^雲端有 45 筆紀錄，最後一次修改 [^，。]+。$/);
  const order = reads(mff).filter((id) => [...first, ...second].some((f) => f.id === id)).slice(-45);
  for (const f of second) expect(order.indexOf(f.id), '在第一批裡').toBeLessThan(16);
  expect(order.indexOf(first[39].id)).toBeLessThan(order.indexOf(first[2].id));
});

test('有的讀取失敗、有的看不懂：寫出幾筆，可以重試，其他照常', { tag: '@WEB-39' }, async ({ page, mff }) => {
  const broken = record({ d: 7 });
  mff.drive.accounts[MEI] = [babies('小寶'), record(), broken, record({ d: 8, food_id: '新的格式' })];
  mff.drive.rule = ({ url }) => (url.includes(broken.id) ? 500 : undefined);
  await openCloud(page, mff.site);
  await expect(cell(page, 5)).toBeVisible();
  await expect(found(page)).toContainText('有 1 筆看不懂，可能是比較新的 App 寫的。');
  await expect(found(page)).toContainText('有 1 筆沒有讀到。', { timeout: 15_000 });
  mff.drive.rule = () => undefined;
  await found(page).getByRole('button', { name: '重試' }).click();
  await expect(cell(page, 7)).toBeVisible();
  await expect(found(page)).not.toContainText('沒有讀到');
});

test('連不上雲端硬碟時說明，可以重試', { tag: '@WEB-39' }, async ({ page, mff }) => {
  mff.drive.accounts[MEI] = [babies('小寶'), record()];
  mff.drive.rule = ({ url }) => (url.includes('spaces=') ? 'drop' : undefined);
  await openCloud(page, mff.site);
  await expect(found(page)).toContainText('連不上 Google 雲端硬碟', { timeout: 15_000 });
  mff.drive.rule = () => undefined;
  await found(page).getByRole('button', { name: '重試' }).click();
  await expect(cell(page, 5)).toBeVisible();
});

// ---------------------------------------------------------------- 內容


// ---------------------------------------------------------------- 內容

test('寶寶清單看不懂時，紀錄照樣看得到', { tag: '@WEB-39' }, async ({ page, mff }) => {
  mff.drive.accounts[MEI] = [cloudFile('mff_babies.json', '壞掉的內容'), record({ note: '還在' })];
  await openCloud(page, mff.site);
  await expect(page.getByRole('button', { name: '第 1 個寶寶' })).toBeVisible();
  await cell(page, 5).click();
  await expect(entry(page).getByText('還在')).toBeVisible();
});

test('一筆紀錄寫出每一個有填的欄位，寫的東西只當文字', { tag: '@WEB-40' }, async ({ page, mff }) => {
  const evil = '<img src=x onerror="window.hacked=1">第二行\n換行';
  mff.drive.accounts[MEI] = [babies('<b>小寶</b>'), record({ clock: '18:05', allergy: 'same_day', reaction: 'like', digestive: 'diarrhea_vomiting', note: evil }), record({ clock: '08:00', food: 8 })];
  await openCloud(page, mff.site);
  await expect(page.getByRole('button', { name: '<b>小寶</b>' })).toBeVisible();
  await cell(page, 5).click();
  await expect(entry(page).locator('h2')).toHaveText([/^08:00　.+地瓜$/, /^18:05　.+十倍粥$/]);
  const [morning, evening] = [0, 1].map((i) => entry(page).getByRole('article').nth(i));
  await expect(evening.locator('dt')).toHaveText(['分組', '準備量', '食用量', '過敏狀況', '用食反應', '腹瀉或嘔吐', '備註']);
  await expect(evening.locator('dd')).toHaveText([/五穀$/, '30 克', '25.5 克', '當天發生過敏', '喜歡', '腹瀉、嘔吐', evil]);
  await expect(morning.locator('dt')).toHaveText(['分組', '準備量', '食用量']);
  expect(await page.evaluate(() => 'hacked' in window)).toBe(false);
});

test('照片看到才載入，點開可以放大；雲端沒有的寫出來', { tag: '@WEB-41' }, async ({ page, mff }) => {
  const photo = cloudMedia(`${PHOTO}.jpg`);
  mff.drive.accounts[MEI] = [babies('小寶'), photo, record({ photos: [PHOTO, randomUUID()] })];
  await openCloud(page, mff.site);
  await expect(cell(page, 5)).toBeVisible();
  expect(reads(mff)).not.toContain(photo.id);
  await cell(page, 5).click();
  await expect(entry(page).locator('img')).toHaveCount(1);
  await expect(entry(page).getByText('還沒有備份到雲端')).toBeVisible();
  await entry(page).getByRole('button', { name: '照片，點開放大' }).first().click();
  await expect(page.getByRole('dialog', { name: '圖片' }).getByRole('img')).toBeVisible();
});

// ---------------------------------------------------------------- 找與看

test('重新整理停在同一天，上一頁回到月曆', { tag: '@WEB-42' }, async ({ page, mff }) => {
  mff.drive.accounts[MEI] = [babies('小寶'), record(), record({ d: 9 })];
  await openCloud(page, mff.site);
  await cell(page, 5).click();
  await expect(entry(page).getByRole('heading', { name: '2025/03/05（三）' })).toBeVisible();
  await page.reload();
  await expect(entry(page).getByText('食用量')).toBeVisible();
  await cell(page, 9).click();
  await expect(entry(page).getByRole('heading', { name: '2025/03/09（日）' })).toBeVisible();
  await page.goBack();
  await expect(entry(page).getByRole('heading', { name: '2025/03/05（三）' })).toBeVisible();
  await page.goBack();
  await expect(entry(page).getByText('選一天來看。')).toBeVisible();
  await page.goto(`${mff.site.url}cloud.html#day/1/2025-03-20`);
  await expect(entry(page).getByText('這一天沒有紀錄。')).toBeVisible();
});

test('同名的檔案用較晚存的那一份，刪除的不顯示', { tag: '@WEB-43' }, async ({ page, mff }) => {
  const id = randomUUID();
  const list = (at: number, name: string): CloudFile => cloudFile('mff_babies.json', { babies: [{ seq: 1, name, created_at: DAY, updated_at: DAY + at, deleted: false }, { seq: 2, name: '刪掉的寶寶', created_at: DAY, updated_at: DAY, deleted: true }] });
  mff.drive.accounts[MEI] = [list(2, '新名字'), list(1, '舊名字'), record({ id, at: 9, note: '新的' }), record({ id, at: 1, note: '舊的' }), record({ d: 6, deleted: true, props: { d: '1' } }), record({ baby: 2, d: 7 })];
  await openCloud(page, mff.site);
  await expect(page.locator('#babies button')).toHaveText(['新名字']);
  await expect(found(page)).toContainText('雲端有 1 筆紀錄');
  await cell(page, 5).click();
  await expect(entry(page).getByText('新的')).toBeVisible();
  await expect(cell(page, 6)).toHaveCount(0);
});

test('換寶寶；月曆最多三排，並標出過敏與腹瀉或嘔吐', { tag: '@WEB-44' }, async ({ page, mff }) => {
  mff.drive.accounts[MEI] = [
    babies('大寶', '二寶'),
    ...[1, 2, 3].map((food) => record({ d: 3, food, clock: `0${food}:00`, at: 50 })), ...[1, 2, 3, 7].map((food) => record({ d: 4, food, clock: `0${food}:00`, at: 50 })),
    record({ d: 10, allergy: 'same_day' }), record({ d: 12, allergy: 'next_day' }), record({ d: 13, digestive: 'vomiting' }), record({ d: 15, digestive: 'diarrhea' }), record({ d: 17, digestive: 'normal', allergy: 'none' }),
    record({ day: '2025-02-28', allergy: 'next_day' }), record({ baby: 2, d: 20, food: 8 }),
  ];
  await openCloud(page, mff.site);
  await expect(cell(page, 3).locator('.entry-line')).toHaveCount(3);
  await expect(cell(page, 4).locator('.entry-line')).toHaveText([/十倍粥$/, /糙米粥$/, '…']);
  await expect(cell(page, 10)).toHaveClass(/\ballergy\b/);
  await expect(cell(page, 12)).not.toHaveClass(/allergy|digestive|both/);
  await expect(cell(page, 13), '前一天寫隔天過敏，這天又嘔吐').toHaveClass(/\bboth\b/);
  await expect(cell(page, 15)).toHaveClass(/\bdigestive\b/);
  await expect(cell(page, 17)).not.toHaveClass(/allergy|digestive|both/);
  await expect(cell(page, 1), '跨月也算').toHaveClass(/\ballergy\b/);
  await page.getByRole('button', { name: '二寶' }).click();
  await expect(cell(page, 20)).toContainText('地瓜');
  await expect(cell(page, 3)).toHaveCount(0);
  await page.getByRole('button', { name: '上個月' }).click();
  await expect(page.getByLabel('月', { exact: true })).toHaveValue('02');
});

test('寬螢幕並排；手機寬度一次一個，不用左右捲動', { tag: '@WEB-45' }, async ({ page, mff }) => {
  mff.drive.accounts[MEI] = [babies('小寶'), cloudMedia(`${PHOTO}.jpg`), record({ note: 'https://example.com/' + 'a'.repeat(200), photos: [PHOTO] })];
  await openCloud(page, mff.site);
  const list = page.getByRole('region', { name: '月曆' });
  const sideways = () => page.evaluate(() => [...document.querySelectorAll('body *')].filter((el) => el.getBoundingClientRect().right > innerWidth + 1).map((el) => `${el.tagName}.${el.className}`).slice(0, 5));
  await page.setViewportSize({ width: 1280, height: 800 });
  await cell(page, 5).click();
  await expect(list).toBeVisible();
  await expect(entry(page)).toBeVisible();
  expect(await sideways(), '沒有東西超出右邊').toEqual([]);
  await page.setViewportSize({ width: 360, height: 740 });
  await expect(list).toBeHidden();
  expect(await sideways(), '沒有東西超出右邊').toEqual([]);
  await entry(page).getByRole('link', { name: '← 回月曆' }).click();
  await expect(list).toBeVisible();
  await expect(entry(page)).toBeHidden();
  expect(await sideways(), '沒有東西超出右邊').toEqual([]);
});

test('食材與單位的名稱用後台發布的；都不認得的寫出編號', { tag: ['@WEB-46', '@API-64'] }, async ({ page, mff }) => {
  const admin = await mff.admin();
  const food = await admin.food(1, '新食材', '🫛'), unit = await admin.unit('湯匙');
  for (const set of ['food_list', 'units'] as const) await admin.published(set);
  mff.drive.accounts[MEI] = [babies('小寶'), record({ food, eaten_unit_id: unit }), record({ food: 99999, clock: '12:00' })];
  await openCloud(page, mff.site);
  await cell(page, 5).click();
  await expect(entry(page).locator('h2')).toHaveText(['09:30　🫛 新食材', '12:00　❔ 不認得的食材（編號 99999）']);
  await expect(entry(page).getByText('25.5 湯匙')).toBeVisible();

  // 沒登入的人拿到的，跟 App 每日檢查拿到的一樣；沒有版本，也沒有時間。
  const [open, app] = [await (await mff.caller()).get('/mama-fufood/api/v1/datasets'), await (await mff.phone(MEI)).catalog()];
  expect(await open.json()).toEqual({ food_list: app.food_list.content, units: app.units.content });
});

test('網站內建的食材與單位，跟 App 內建的一樣', { tag: '@WEB-46' }, ({ mff }) => {
  for (const name of ['food_list', 'units']) {
    expect(mff.site.original(`data/${name}.json`)?.toString('utf8'), name).toBe(readFileSync(new URL(`../../mama-fufood-app/assets/datasets/${name}.json`, import.meta.url), 'utf8'));
  }
});
