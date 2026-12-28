import { expect, test } from './app.ts';

const NOT_MEDICAL = '本 App 僅供記錄與參考，非基於醫學知識做的判斷。寶寶有任何反應，請諮詢醫師。';

test('沒登入、後端不在線上，首頁的內容都看得到', { tag: '@WEB-1' }, async ({ page, mff }) => {
  mff.offline();
  await page.goto(mff.site.url);
  await expect(page.getByText('記錄寶寶的副食品')).toBeVisible();
  for (const name of ['你的資料只在你手上', '下載']) await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
});

test('四個頁籤與網址互相對應', { tag: '@WEB-2' }, async ({ page, mff }) => {
  const intro = page.getByRole('heading', { name: '你的資料只在你手上' });
  const documents = [
    { tab: '使用者條款', doc: 'terms', heading: page.getByRole('heading', { name: '一、本 App 是什麼' }) },
    { tab: '隱私權政策', doc: 'privacy', heading: page.getByRole('heading', { name: '一句話說明' }) },
    { tab: '判斷邏輯說明', doc: 'judgement_guide', heading: page.getByRole('heading', { name: '這一頁在說什麼' }) },
  ];
  const onlyShows = async (doc: string) => {
    await expect(intro).toBeVisible({ visible: doc === '' });
    for (const d of documents) await expect(d.heading).toBeVisible({ visible: d.doc === doc });
    await expect(page).toHaveURL(mff.site.url + (doc && `?doc=${doc}`));
  };

  await page.goto(mff.site.url);
  await onlyShows('');
  for (const d of documents) {
    await page.getByRole('button', { name: d.tab }).click();
    await onlyShows(d.doc);
  }
  await page.getByRole('button', { name: '介紹' }).click();
  await onlyShows('');

  for (const d of documents) {
    await page.goto(`${mff.site.url}?doc=${d.doc}`);
    await onlyShows(d.doc);
  }
});

test('網址的 doc 是別的值時顯示介紹', { tag: '@WEB-3' }, async ({ page, mff }) => {
  for (const doc of ['abc', 'constructor']) {
    await page.goto(`${mff.site.url}?doc=${doc}`);
    await expect(page.getByRole('heading', { name: '你的資料只在你手上' }), doc).toBeVisible();
    await expect(page, doc).toHaveURL(mff.site.url);
  }
});

test('下載按鈕連到對的 Release 檔案', { tag: '@WEB-4' }, async ({ page, mff }) => {
  mff.site.config = { apkVersion: '9.8.7' };
  await page.goto(mff.site.url);
  await expect(page.getByRole('link', { name: '下載最新版媽媽記副食品' })).toHaveAttribute('href', /^https:\/\/github\.com\/[\w-]+\/mama-fufood-app\/releases\/download\/v9\.8\.7\/mama-fufood-9\.8\.7\.apk$/);
  await expect(page.getByText('版本 9.8.7')).toBeVisible();
});

test('沒有版本號時不顯示下載', { tag: '@WEB-5' }, async ({ page, mff }) => {
  mff.site.config = { apkVersion: '' };
  await page.goto(mff.site.url);
  await expect(page.getByText('目前尚未在 Google Play 上架。')).toBeVisible();
  await expect(page.getByRole('link', { name: '下載最新版媽媽記副食品' })).toBeHidden();
  await expect(page.getByText(/版本 \d/)).toBeHidden();
});

test('Google Play 的說明或按鈕', { tag: '@WEB-6' }, async ({ page, mff }) => {
  const notYet = page.getByText('目前尚未在 Google Play 上架。');
  const button = page.getByRole('link', { name: '到 Google Play 下載' });
  mff.site.config = { playUrl: '' };
  await page.goto(mff.site.url);
  await expect(notYet).toBeVisible();
  await expect(button).toBeHidden();

  mff.site.config = { playUrl: 'https://play.google.com/store/apps/details?id=example' };
  await page.reload();
  await expect(button).toHaveAttribute('href', 'https://play.google.com/store/apps/details?id=example');
  await expect(notYet).toBeHidden();
});

test('深色或淺色跟著系統', { tag: '@WEB-8' }, async ({ page, mff }) => {
  await page.goto(mff.site.url);
  const brightness = (property: 'backgroundColor' | 'color') => page.evaluate((name) => {
    const [r, g, b] = getComputedStyle(document.body)[name].match(/\d+/g)!.map(Number);
    return (r + g + b) / 3;
  }, property);
  await page.emulateMedia({ colorScheme: 'dark' });
  expect(await brightness('backgroundColor')).toBeLessThan(70);
  expect(await brightness('color')).toBeGreaterThan(180);
  await page.emulateMedia({ colorScheme: 'light' });
  expect(await brightness('backgroundColor')).toBeGreaterThan(180);
  expect(await brightness('color')).toBeLessThan(70);
});

test('首頁與文件的單獨頁面，都寫明僅供記錄與參考', { tag: '@WEB-27' }, async ({ page, mff }) => {
  for (const name of ['', 'legal.html?doc=terms', 'legal.html?doc=privacy', 'legal.html?doc=judgement_guide']) {
    await page.goto(mff.site.url + name);
    await expect(page.getByText(NOT_MEDICAL).first(), name || '首頁').toBeVisible();
  }
});
