import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, stall, settle, test } from './app.ts';

const IN_APP = join(import.meta.dirname, '../../mama-fufood-app/assets/texts');
const DOCUMENTS = [
  { doc: 'terms', tab: '使用者條款', sign: '一、本 App 是什麼' },
  { doc: 'privacy', tab: '隱私權政策', sign: '一句話說明' },
  { doc: 'judgement_guide', tab: '判斷邏輯說明', sign: '這一頁在說什麼' },
];
const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true });

test('網站的三份文件跟 App 內建的一字不差', { tag: '@WEB-9' }, async ({ mff, request }) => {
  for (const { doc } of DOCUMENTS) {
    const onSite = await (await request.get(`${mff.site.url}legal/${doc}.md`)).body();
    expect(onSite.equals(readFileSync(join(IN_APP, `${doc}.md`))), doc).toBe(true);
  }
});

test('三份文件的單獨頁面，內容跟首頁的頁籤一樣', { tag: '@WEB-10' }, async ({ page, mff }) => {
  for (const { doc, tab, sign } of DOCUMENTS) {
    await page.goto(`${mff.site.url}?doc=${doc}`);
    await expect(heading(page, sign)).toBeVisible();
    const onHome = await page.getByRole('article').innerText();

    await page.goto(`${mff.site.url}legal.html?doc=${doc}`);
    await expect(heading(page, sign)).toBeVisible();
    await expect(page.getByRole('banner').getByText(tab, { exact: true })).toBeVisible();
    expect(await page.getByRole('article').innerText()).toBe(onHome);
    await page.getByRole('link', { name: '回首頁' }).last().click();
    await expect(heading(page, '你的資料只在你手上')).toBeVisible();
  }
});

test('單獨頁面沒有指定文件時的說明', { tag: '@WEB-11' }, async ({ page, mff }) => {
  for (const query of ['', '?doc=abc', '?doc=constructor']) {
    await page.goto(`${mff.site.url}legal.html${query}`);
    await expect(page.getByText('找不到這份文件。')).toBeVisible();
    await page.getByRole('article').getByRole('link', { name: '回首頁' }).click();
    await expect(heading(page, '你的資料只在你手上')).toBeVisible();
  }
});

test('格式正確顯示，奇怪的寫法照字面顯示，頁面不會卡住', { tag: '@WEB-12' }, async ({ page, mff }) => {
  mff.site.files['legal/terms.md'] = [
    '# 大標題', '## 小標題', '一段文字，有**粗體字**、[連結文字](https://example.com/a)、<https://example.com/b> 和 mail@example.com。', '',
    '- 項目甲', '- 項目乙', '', '1. 第一步', '2. 第二步', '',
    '> 引言的第一行', '> 引言的第二行', '',
    '| 欄一 | 欄二 |', '|---|---|', '| 格子甲 | 格子乙 |', '',
    '#標籤', '', '##### 五個井號', '', '---文字', '', '-沒有空白', '', '1.沒有空白', '', '**沒有關起來', '',
    '|', '', '>', '', '*', '', '#', '', '---', '', '[沒有網址]()', '', '最後一行',
  ].join('\n');
  await page.goto(`${mff.site.url}?doc=terms`);
  const article = page.getByRole('article');

  await expect(heading(page, '大標題')).toBeVisible();
  await expect(heading(page, '小標題')).toBeVisible();
  await expect(article.getByRole('strong').filter({ hasText: '粗體字' })).toBeVisible();
  await expect(article.getByRole('link', { name: '連結文字' })).toHaveAttribute('href', 'https://example.com/a');
  await expect(article.getByRole('link', { name: 'https://example.com/b' })).toHaveAttribute('href', 'https://example.com/b');
  await expect(article.getByRole('link', { name: 'mail@example.com' })).toHaveAttribute('href', 'mailto:mail@example.com');
  await expect(article.getByRole('listitem')).toHaveText(['項目甲', '項目乙', '第一步', '第二步']);
  await expect(article.getByRole('blockquote').first()).toContainText('引言的第二行');
  await expect(article.getByRole('columnheader', { name: '欄二' })).toBeVisible();
  await expect(article.getByRole('cell', { name: '格子乙' })).toBeVisible();
  for (const literal of ['#標籤', '##### 五個井號', '---文字', '-沒有空白', '1.沒有空白', '**沒有關起來', '最後一行']) await expect(article.getByText(literal, { exact: true })).toBeVisible();
  // 頁面還有反應。
  await page.getByRole('button', { name: '介紹' }).click();
  await expect(heading(page, '你的資料只在你手上')).toBeVisible();
});

test('載入失敗時說明，再按一次重新載入', { tag: '@WEB-13' }, async ({ page, mff }) => {
  mff.site.rule = ({ url }) => (url.includes('legal/terms.md') ? 'drop' : undefined);
  await page.goto(mff.site.url);
  await page.getByRole('button', { name: '使用者條款' }).click();
  await expect(page.getByText('載入失敗，請重新整理。')).toBeVisible();

  mff.site.rule = () => undefined;
  await page.getByRole('button', { name: '使用者條款' }).click();
  await expect(heading(page, '一、本 App 是什麼')).toBeVisible();
  await expect(page.getByText('載入失敗')).toBeHidden();
});

for (const { how, verdict } of [{ how: '最後載入成功', verdict: undefined }, { how: '最後載入失敗', verdict: 'drop' as const }]) {
  test(`比較慢的舊載入不會蓋掉後來打開的頁籤：${how}`, { tag: '@WEB-25' }, async ({ page, mff }) => {
    const release = stall(mff.site, (_method, url) => url.includes('legal/terms.md'));
    await page.goto(mff.site.url);
    await page.getByRole('button', { name: '使用者條款' }).click();
    await page.getByRole('button', { name: '隱私權政策' }).click();
    await expect(heading(page, '一句話說明')).toBeVisible();

    const over = page.waitForEvent(verdict ? 'requestfailed' : 'requestfinished', (request) => request.url().includes('legal/terms.md'));
    release(verdict);
    await over;
    await settle(page);
    await expect(heading(page, '一句話說明')).toBeVisible();
    await expect(page.getByText('載入失敗')).toBeHidden();
    await expect(heading(page, '一、本 App 是什麼')).toBeHidden();
  });
}
