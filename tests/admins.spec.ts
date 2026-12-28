import { ADMIN, SECOND, addAdmin, asked, consoleLink, enterConsole, expect, googleButton, openTab, row, signIn, tab, test } from './app.ts';

test('新增的管理員馬上能登入', { tag: '@ADM-32' }, async ({ page, mff, visitor }) => {
  const theirs = await visitor();
  await theirs.goto(mff.site.url);
  await signIn(theirs, SECOND);
  await expect(theirs.getByText('這個帳號不是管理員')).toBeVisible();

  await enterConsole(page, mff);
  await openTab(page, '管理員');
  await addAdmin(page, SECOND.toUpperCase(), '新同事');
  await expect(row(page, SECOND)).toContainText('新同事');

  await enterConsole(theirs, mff, SECOND);
});

test('移除的管理員馬上失去權限', { tag: '@ADM-33' }, async ({ page, mff, visitor }) => {
  await (await mff.admin()).do('POST', '/admins', { email: SECOND });
  const theirs = await visitor();
  await enterConsole(theirs, mff, SECOND);
  await openTab(theirs, '管理員');

  await enterConsole(page, mff);
  await openTab(page, '管理員');
  await asked(page, () => row(page, SECOND).getByRole('button', { name: '移除' }).click());
  await expect(row(page, SECOND)).toBeHidden();

  await tab(theirs, '系統').click();
  await expect(googleButton(theirs)).toBeVisible();
  await signIn(theirs, SECOND);
  await expect(theirs.getByText('這個帳號不是管理員')).toBeVisible();
  await expect(consoleLink(theirs)).toBeHidden();
});

test('第一位管理員與自己不能移除', { tag: '@ADM-34' }, async ({ page, mff }) => {
  const [, second] = await mff.admins();
  await enterConsole(page, mff, SECOND);
  await openTab(page, '管理員');
  await expect(row(page, ADMIN)).toContainText('環境變數設定');
  await expect(row(page, ADMIN).getByRole('button', { name: '移除' })).toBeHidden();

  expect((await second.call('DELETE', `/admins/${ADMIN}`)).status()).toBe(400);
  await asked(page, () => row(page, SECOND).getByRole('button', { name: '移除' }).click());
  await expect(page.getByText('不能移除自己')).toBeVisible();
  await expect(row(page, SECOND)).toBeVisible();
  await openTab(page, '系統');

  // 設定指定他是第一位管理員之前，就已經在資料表裡的。
  await mff.sql('INSERT INTO admins (email) VALUES (%s)', [ADMIN]);
  await openTab(page, '管理員');
  await expect(row(page, ADMIN)).toHaveCount(1);
  await expect(row(page, ADMIN)).toContainText('環境變數設定');
  await expect(row(page, ADMIN).getByRole('button', { name: '移除' })).toBeHidden();
});

test('再新增一次會更新備註', { tag: '@ADM-35' }, async ({ page, mff }) => {
  await enterConsole(page, mff);
  await openTab(page, '管理員');
  for (const note of ['原本的備註', '新的備註']) {
    await addAdmin(page, SECOND, note);
    await expect(row(page, SECOND)).toContainText(note);
  }
  await expect(row(page, SECOND)).toHaveCount(1);
  await expect(row(page, SECOND)).not.toContainText('原本的備註');
});

test('第一位管理員的 Email 不能再新增', { tag: '@ADM-42' }, async ({ page, mff }) => {
  await enterConsole(page, mff);
  await openTab(page, '管理員');
  await addAdmin(page, ADMIN, '再新增一次');
  await expect(page.getByText(/已經是.*管理員/)).toBeVisible();
  await openTab(page, '管理員');
  await expect(row(page, ADMIN)).toHaveCount(1);
  await expect(row(page, ADMIN)).toContainText('環境變數設定');
  await expect(row(page, ADMIN)).not.toContainText('再新增一次');
  await expect(row(page, ADMIN).getByRole('button', { name: '移除' })).toBeHidden();
});
