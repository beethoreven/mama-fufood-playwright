import type { Page } from '@playwright/test';
import { MEI, SECOND, addItem, adding, asked, edit, enterConsole, expect, groupChoice, stall, item, listed, release, section, settle, test, type Kind } from './app.ts';

const pending = '草稿有未發布的修改';
const same = '和發布版本一樣';
const PATHS: Record<Kind, 'groups' | 'foods' | 'units'> = { 分組: 'groups', 食材: 'foods', 單位: 'units' };
const KINDS: Kind[] = ['分組', '食材', '單位'];

const publish = (page: Page, name: '副食品清單' | '單位') => asked(page, () => release(page, name).publish.click());

/** 改一個地方，等它存好、整頁用新的資料重畫。 */
async function change(page: Page, action: () => Promise<unknown>): Promise<void> {
  const stored = page.waitForResponse((reply) => reply.request().method() === 'PATCH');
  const redrawn = page.waitForResponse((reply) => reply.url().endsWith('/api/admin/overview') && reply.request().method() === 'GET');
  await action();
  expect((await stored).status()).toBe(200);
  await (await redrawn).finished();
  await settle(page);
}

/** 關掉上一個訊息，下一個同樣的訊息才分得出來是新的。 */
async function dismiss(page: Page): Promise<void> {
  const close = page.getByRole('button', { name: '關閉訊息' });
  if (await close.isVisible()) await close.click();
  await expect(close).toBeHidden();
}

// ---------------------------------------------------------------- 看與改

test('列出的分組、食材與單位跟手機拿到的一樣', { tag: '@ADM-15' }, async ({ page, mff }) => {
  const { food_list, units } = await (await mff.phone(MEI)).catalog();
  await enterConsole(page, mff);
  expect(await listed(page, '分組')).toEqual(food_list.content.groups);
  expect(await listed(page, '單位')).toEqual(units.content.units);
  const foods = [];
  for (const group of food_list.content.groups) {
    await groupChoice(page).selectOption(String(group.id));
    foods.push(...await listed(page, '食材'));
  }
  expect(foods).toEqual(food_list.content.foods);
  expect([food_list.content.groups.length, foods.length, units.content.units.length]).toEqual([11, 105, 5]);
});

test('修改先存成草稿，發布後 App 才拿到；兩份分開發布', { tag: '@ADM-16' }, async ({ page, mff }) => {
  const phone = await mff.phone(MEI);
  const before = await phone.catalog();
  await enterConsole(page, mff);
  await change(page, () => edit(item(page, '分組', 1).name, '穀物'));
  await change(page, () => edit(item(page, '食材', 1).emoji, '🍙'));
  await change(page, () => item(page, '食材', 2).disabled.check());
  await change(page, () => edit(item(page, '單位', 2).name, 'ml'));
  expect(await phone.catalog(), '還沒發布').toEqual(before);

  await publish(page, '副食品清單');
  await expect(page.getByText('已發布版本')).toBeVisible();
  const foods = await phone.catalog();
  expect(foods.food_list.version > before.food_list.version).toBe(true);
  expect(foods.food_list.content.groups[0]).toMatchObject({ id: 1, name: '穀物' });
  expect(foods.food_list.content.foods.slice(0, 2)).toMatchObject([{ id: 1, emoji: '🍙', disabled: false }, { id: 2, disabled: true }]);
  expect(foods.units, '單位還沒發布').toEqual(before.units);

  await settle(page);
  await publish(page, '單位');
  await expect.poll(async () => (await phone.catalog()).units.content.units[1].name).toBe('ml');
  expect((await phone.catalog()).food_list).toEqual(foods.food_list);
});

test('寫出發布的版本與時間，沒發布的修改會標出來', { tag: '@ADM-17' }, async ({ page, mff }) => {
  const phone = await mff.phone(MEI);
  const seed = await phone.catalog();
  await enterConsole(page, mff);
  const foods = release(page, '副食品清單');
  const units = release(page, '單位');
  for (const [{ line, publish: button }, version] of [[foods, seed.food_list.version], [units, seed.units.version]] as const) {
    await expect(line).toContainText(`目前發布：${version}`);
    await expect(line).toContainText(same);
    await expect(button).toBeDisabled();
  }

  await change(page, () => edit(item(page, '食材', 1).name, '米粥'));
  await expect(foods.line).toContainText(pending);
  await expect(foods.line).not.toContainText(same);
  await expect(foods.publish).toBeEnabled();
  await expect(units.line).toContainText(same);

  await publish(page, '副食品清單');
  await expect(foods.line).toContainText(same);
  await expect(foods.publish).toBeDisabled();
  const { version } = (await phone.catalog()).food_list;
  await expect(foods.line).toContainText(`目前發布：${version}`);
  const [[at]] = await mff.sql("SELECT to_char(max(published_at) AT TIME ZONE 'Asia/Taipei', 'YYYY-MM-DD HH24:MI') FROM dataset_releases WHERE dataset = 'food_list'");
  await expect(foods.line, '發布的台北時間').toContainText(`${at} GMT+8`);

  await change(page, () => edit(item(page, '食材', 1).name, '改一下'));
  await expect(foods.line).toContainText(pending);
  await change(page, () => edit(item(page, '食材', 1).name, '米粥'));
  await expect(foods.line, '改回發布的內容').toContainText(same);
  await expect(foods.publish).toBeDisabled();
});

test('改了欄位馬上發布，發布的是剛才改的內容', { tag: '@ADM-47' }, async ({ page, mff }) => {
  await (await mff.admin()).do('PATCH', '/foods/2', { name: '先改的' });
  const phone = await mff.phone(MEI);
  await enterConsole(page, mff);
  const letGo = stall(mff.relay, (method) => method === 'PATCH');
  await item(page, '食材', 1).name.fill('後改的');
  await publish(page, '副食品清單');
  await settle(page);
  letGo();
  await expect(page.getByText('已發布版本')).toBeVisible();
  expect((await phone.catalog()).food_list.content.foods.slice(0, 2).map((food: any) => food.name)).toEqual(['後改的', '先改的']);
});

test('新增之後馬上發布，發布的內容有剛才新增的', { tag: '@ADM-47' }, async ({ page, mff }) => {
  await (await mff.admin()).do('PATCH', '/foods/2', { name: '先改的' });
  const phone = await mff.phone(MEI);
  await enterConsole(page, mff);
  const letGo = stall(mff.relay, (method, url) => method === 'POST' && url.endsWith('/foods'));
  await adding(page, '食材').name.fill('新食材');
  await adding(page, '食材').emoji.fill('🍚');
  await adding(page, '食材').add.click();
  await publish(page, '副食品清單');
  await settle(page);
  letGo();
  await expect(page.getByText('已發布版本')).toBeVisible();
  expect((await phone.catalog()).food_list.content.foods.map((food: any) => food.name)).toContain('新食材');
});

test('刪除之後馬上發布，發布的內容沒有剛才刪除的', { tag: '@ADM-47' }, async ({ page, mff }) => {
  const admin = await mff.admin();
  await admin.do('PATCH', '/units/2', { name: 'ml' });
  const unit = await admin.unit('要刪的');
  const phone = await mff.phone(MEI);
  await enterConsole(page, mff);
  const letGo = stall(mff.relay, (method) => method === 'DELETE');
  await asked(page, () => item(page, '單位', unit).remove.click());
  await publish(page, '單位');
  await settle(page);
  letGo();
  await expect(page.getByText('已發布版本')).toBeVisible();
  expect((await phone.catalog()).units.content.units.map((u: any) => u.name)).toEqual(['克', 'ml', '口', '小匙', '大匙']);
});

for (const { what, act, why } of [
  { what: '修改', act: async (page: Page) => { await item(page, '食材', 1).name.fill(''); }, why: /食材名稱不能空白.*沒有發布/ },
  { what: '新增', act: async (page: Page) => { await adding(page, '食材').name.fill('四個字的'); await adding(page, '食材').emoji.fill('🍚'); await adding(page, '食材').add.click(); }, why: /食材名稱最多 3 個字.*沒有發布/ },
]) {
  test(`剛才的${what}沒有存成功，就不發布`, { tag: '@ADM-47' }, async ({ page, mff }) => {
    await (await mff.admin()).do('PATCH', '/foods/2', { name: '先改的' });
    const phone = await mff.phone(MEI);
    const before = await phone.catalog();
    await enterConsole(page, mff);
    const letGo = stall(mff.relay, (method, url) => (method === 'PATCH' || method === 'POST') && /\/foods(\/1)?$/.test(url));
    await act(page);
    await publish(page, '副食品清單');
    await settle(page);
    letGo();
    await expect(page.getByText(why)).toBeVisible();
    await settle(page);
    expect(await phone.catalog()).toEqual(before);
  });
}

test('同一個欄位很快改兩次，留下後面那一次', { tag: '@ADM-48' }, async ({ page, mff }) => {
  await enterConsole(page, mff);
  const letGo = stall(mff.relay, (method) => method === 'PATCH');
  await edit(item(page, '分組', 1).name, '第一次改');
  await edit(item(page, '分組', 1).name, '第二次改');
  await settle(page);
  letGo();
  await expect.poll(() => mff.relay.seen.filter((request) => request.method === 'PATCH' && request.status).length, '兩次都處理完').toBe(2);
  expect((await (await mff.admin()).draft()).groups[0].name).toBe('第二次改');
});

test('兩位管理員同時編輯，各改各的都留下', { tag: '@ADM-59' }, async ({ page, mff, visitor }) => {
  const [admin] = await mff.admins();
  const first = async () => (await admin.draft()).foods[0];
  const theirs = await visitor();
  await enterConsole(page, mff);
  await enterConsole(theirs, mff, SECOND);
  await change(theirs, () => edit(item(theirs, '食材', 1).name, '米粥'));
  await change(page, () => edit(item(page, '食材', 1).emoji, '🍙'));
  expect(await first(), '各改各的').toMatchObject({ id: 1, name: '米粥', emoji: '🍙' });

  await change(theirs, () => edit(item(theirs, '食材', 1).name, '甲粥'));
  await change(page, () => edit(item(page, '食材', 1).name, '乙粥'));
  expect(await first(), '改到同一個，留下後存的').toMatchObject({ id: 1, name: '乙粥', emoji: '🍙' });
});

// ---------------------------------------------------------------- 新增與刪除

for (const kind of KINDS) {
  test(`${kind}的編號不重複使用，發布過的不能刪除、可以停用`, { tag: '@ADM-18' }, async ({ page, mff }) => {
    const admin = await mff.admin();
    const last = Math.max(...(await admin.draft())[PATHS[kind]].map((x) => x.id));
    await enterConsole(page, mff);
    await addItem(page, kind, '要刪');
    await asked(page, () => item(page, kind, last + 1).remove.click());
    await expect(page.getByText('已刪除')).toBeVisible();
    await expect(item(page, kind, last + 1).row).toBeHidden();
    await addItem(page, kind, '後來');
    await expect(item(page, kind, last + 2).name).toHaveValue('後來');
    await expect(item(page, kind, last + 1).row).toBeHidden();

    const published = kind === '單位' ? 2 : 1;
    await expect(item(page, kind, published).row).toContainText('已發布');
    await expect(item(page, kind, published).remove).toBeHidden();
    const refused = await admin.call('DELETE', `/${PATHS[kind]}/${published}`);
    expect(refused.status()).toBe(400);
    expect((await refused.json()).error).toContain('只能停用');
    await change(page, () => item(page, kind, published).disabled.check());
    expect((await admin.draft())[PATHS[kind]].find((x) => x.id === published)).toMatchObject({ disabled: true, published: true });
  });
}

test('還有食材的分組不能刪除', { tag: '@ADM-56' }, async ({ page, mff }) => {
  const admin = await mff.admin();
  const group = await admin.group('新分組');
  const food = await admin.food(group, '新食材');
  await enterConsole(page, mff);
  await asked(page, () => item(page, '分組', group).remove.click());
  await expect(page.getByText('分組裡還有食材，不能刪除')).toBeVisible();
  const draft = await admin.draft();
  expect(draft.groups.map((g) => g.id)).toContain(group);
  expect(draft.foods.map((f) => f.id)).toContain(food);
});

for (const kind of KINDS) {
  test(`新增${kind}還在處理時再按一次，不會多一個`, { tag: '@ADM-46' }, async ({ page, mff }) => {
    const admin = await mff.admin();
    const before = (await admin.draft())[PATHS[kind]].length;
    await enterConsole(page, mff);
    const letGo = stall(mff.relay, (method, url) => method === 'POST' && url.endsWith(`/${PATHS[kind]}`));
    const form = adding(page, kind);
    await form.name.fill('只要');
    if (kind !== '單位') await form.emoji.fill('🍚');
    await form.add.click();
    await form.add.click({ force: true }); // 處理中可能按不下去，照樣按
    await settle(page);
    letGo();
    await expect(page.getByText(`已新增${kind}`)).toBeVisible();
    await settle(page);
    const after = (await admin.draft())[PATHS[kind]];
    expect(after).toHaveLength(before + 1);
    expect(after.filter((x) => x.name === '只要')).toHaveLength(1);
  });
}

test('新增的排在最後面', { tag: '@ADM-51' }, async ({ page, mff }) => {
  const phone = await mff.phone(MEI);
  await enterConsole(page, mff);
  await groupChoice(page).selectOption('2');
  for (const kind of KINDS) {
    await addItem(page, kind, '最後');
    expect((await listed(page, kind)).at(-1), kind).toMatchObject({ name: '最後' });
  }
  for (const name of ['副食品清單', '單位'] as const) {
    await publish(page, name);
    await expect(release(page, name).line).toContainText(same);
  }
  const { food_list, units } = await phone.catalog();
  expect(food_list.content.groups.at(-1).name).toBe('最後');
  expect(food_list.content.foods.filter((food: any) => food.group_id === 2).at(-1).name).toBe('最後');
  expect(units.content.units.at(-1).name).toBe('最後');
});

test('別的儲存完成，不會清掉正在打的字', { tag: '@ADM-23' }, async ({ page, mff }) => {
  const admin = await mff.admin();
  await enterConsole(page, mff);
  const letGo = stall(mff.relay, (method) => method === 'PATCH');
  const typing = item(page, '食材', 2).name;
  await item(page, '食材', 1).name.fill('甲粥');
  await typing.click();
  await typing.press('ControlOrMeta+a');
  await page.keyboard.type('乙');
  const redrawn = page.waitForResponse((reply) => reply.url().endsWith('/api/admin/overview'));
  letGo();
  await (await redrawn).finished();
  await settle(page);
  await expect(typing).toBeFocused();
  await page.keyboard.type('粥');
  await expect(typing).toHaveValue('乙粥');
  expect(mff.relay.seen.filter((request) => request.method === 'PATCH').map((request) => request.url), '打到一半的不會先存').toEqual([expect.stringMatching(/\/foods\/1$/)]);
  await typing.press('Tab');
  await expect.poll(async () => (await admin.draft()).foods.slice(0, 2).map((food) => food.name)).toEqual(['甲粥', '乙粥']);
});

test('正在打字的欄位自己被拒絕，離開之後畫面照樣換成新的', { tag: '@ADM-23' }, async ({ page, mff }) => {
  await enterConsole(page, mff);
  const name = (id: number) => item(page, '食材', id).name;
  await (await mff.admin()).do('PATCH', '/foods/3', { name: '丙粥' });
  const letGo = stall(mff.relay, (method) => method === 'PATCH');
  await name(1).fill('甲粥');
  await name(2).click();
  await name(2).press('ControlOrMeta+a');
  await page.keyboard.type('四個字的');
  const redrawn = page.waitForResponse((reply) => reply.url().endsWith('/api/admin/overview'));
  letGo();
  await (await redrawn).finished();
  await settle(page);
  await expect(name(3), '還在打字，先不換').not.toHaveValue('丙粥');
  await name(2).press('Tab');
  await expect(page.getByText('食材名稱最多 3 個字')).toBeVisible();
  await expect(name(3), '離開之後換成新的').toHaveValue('丙粥');
  await expect(name(2)).toHaveValue('四個字的');
  await expect(name(2), '標出來').toHaveAttribute('aria-invalid', 'true');
});

test('還在存的修改與被拒絕的文字，別的儲存完成後也還在', { tag: '@ADM-23' }, async ({ page, mff }) => {
  const admin = await mff.admin();
  await enterConsole(page, mff);
  const name = (id: number) => item(page, '食材', id).name;
  const letGo = stall(mff.relay, (method, url) => method === 'PATCH' && url.endsWith('/foods/2'));
  await change(page, async () => {
    await edit(name(1), '甲粥');
    await edit(name(2), '乙粥');
    await item(page, '單位', 3).disabled.check();
  });
  await expect(name(2), '還在存').toHaveValue('乙粥');
  await expect(item(page, '單位', 3).disabled, '還在存').toBeChecked();
  letGo();
  await expect.poll(async () => (await admin.draft()).units[2].disabled).toBe(true);
  expect((await admin.draft()).foods.slice(0, 2).map((food) => food.name)).toEqual(['甲粥', '乙粥']);

  await edit(name(3), '四個字的');
  await expect(page.getByText('食材名稱最多 3 個字')).toBeVisible();
  await change(page, () => edit(item(page, '食材', 4).sort, '9'));
  await expect(name(3), '被拒絕的').toHaveValue('四個字的');
  await expect(name(3), '標出來').toHaveAttribute('aria-invalid', 'true');
  await change(page, () => edit(name(3), '三個字'));
  await expect(name(3)).toHaveValue('三個字');
  await expect(name(3), '改對了').not.toHaveAttribute('aria-invalid', 'true');
  expect((await admin.draft()).foods.find((food) => food.id === 3).name).toBe('三個字');
});

test('斷線時沒有存成功的文字會標出來，再離開一次就重試', { tag: '@ADM-23' }, async ({ page, mff }) => {
  await enterConsole(page, mff);
  const { name } = item(page, '食材', 1);
  mff.offline();
  await edit(name, '米粥');
  await expect(page.getByText('連不上後端')).toBeVisible();
  await expect(name).toHaveValue('米粥');
  await expect(name, '標出來').toHaveAttribute('aria-invalid', 'true');

  mff.online();
  await name.click();
  await change(page, () => name.press('Tab'));
  await expect(name).toHaveValue('米粥');
  await expect(name, '存好了').not.toHaveAttribute('aria-invalid', 'true');
  expect((await (await mff.admin()).draft()).foods[0].name).toBe('米粥');
});

test('「新增」還沒送出的內容，別的儲存完成後還在', { tag: '@ADM-23' }, async ({ page, mff }) => {
  const admin = await mff.admin();
  await enterConsole(page, mff);
  const typed = { 分組: ['新分組', '🍎'], 食材: ['新食材', '🍏'], 單位: ['新單位', ''] } as const;
  for (const kind of KINDS) {
    await adding(page, kind).name.fill(typed[kind][0]);
    if (kind !== '單位') await adding(page, kind).emoji.fill(typed[kind][1]);
  }
  await change(page, () => edit(item(page, '食材', 1).sort, '5'));
  for (const [index, kind] of KINDS.entries()) {
    for (const left of KINDS.slice(index)) {
      await expect(adding(page, left).name, `新增${kind}之前的${left}`).toHaveValue(typed[left][0]);
      if (left !== '單位') await expect(adding(page, left).emoji).toHaveValue(typed[left][1]);
    }
    await adding(page, kind).add.click();
    await expect(page.getByText(`已新增${kind}`)).toBeVisible();
    await expect(adding(page, kind).name, `新增${kind}之後`).toHaveValue('');
    await settle(page);
  }
  const draft = await admin.draft();
  for (const kind of KINDS) expect(draft[PATHS[kind]].map((x) => x.name), kind).toContain(typed[kind][0]);
});

test('排序只收 0～100000 的整數', { tag: '@ADM-43' }, async ({ page, mff }) => {
  const admin = await mff.admin();
  await enterConsole(page, mff);
  const before = await admin.draft();
  for (const kind of KINDS) {
    for (const wrong of ['abc', '12abc', '1.5', '-1', '100001', '']) {
      await dismiss(page);
      await edit(item(page, kind, 1).sort, wrong);
      await expect(page.getByText('排序序號要是 0~100000 的整數'), `${kind}：${wrong || '留空'}`).toBeVisible();
    }
  }
  await settle(page);
  expect(await admin.draft()).toEqual(before);
  for (const kind of KINDS) {
    await change(page, () => edit(item(page, kind, 1).sort, '100000'));
    expect((await admin.draft())[PATHS[kind]].find((x) => x.id === 1).sort, kind).toBe(100000);
  }
});

// ---------------------------------------------------------------- 食材的分組

test('食材跟著選的分組；選著的分組不在了，就改成第一個', { tag: '@ADM-52' }, async ({ page, mff }) => {
  const admin = await mff.admin();
  const inGroup = async (id: number) => (await admin.draft()).foods.filter((food) => food.group_id === id).map((food) => food.id);
  const shown = async () => (await listed(page, '食材')).map((food) => food.id);
  await enterConsole(page, mff);
  await expect(groupChoice(page)).toHaveValue('1');
  await groupChoice(page).selectOption('3');
  expect(await shown()).toEqual(await inGroup(3));

  await addItem(page, '分組', '新分組');
  await groupChoice(page).selectOption('12');
  expect(await shown()).toEqual([]);
  await addItem(page, '食材', '新食材');
  expect(await shown()).toEqual(await inGroup(12));

  await asked(page, () => item(page, '食材', 106).remove.click());
  await expect(item(page, '食材', 106).row).toBeHidden();
  await asked(page, () => item(page, '分組', 12).remove.click());
  await expect(item(page, '分組', 12).row).toBeHidden();
  await expect(groupChoice(page)).toHaveValue('1');
  expect(await shown(), '選單上選的分組的食材').toEqual(await inGroup(1));
  await addItem(page, '食材', '再新增');
  expect((await admin.draft()).foods.find((food) => food.name === '再新增')).toMatchObject({ group_id: 1 });
});

test('食材可以改到別的分組，編號不變', { tag: '@ADM-53' }, async ({ page, mff }) => {
  await enterConsole(page, mff);
  await change(page, () => item(page, '食材', 1).group.selectOption('2'));
  await expect(item(page, '食材', 1).row).toBeHidden();
  await groupChoice(page).selectOption('2');
  await expect(item(page, '食材', 1).name).toHaveValue('十倍粥');
  await publish(page, '副食品清單');
  await expect(page.getByText('已發布版本')).toBeVisible();
  const { foods } = (await (await mff.phone(MEI)).catalog()).food_list.content;
  expect(foods.filter((food: any) => food.id === 1)).toMatchObject([{ name: '十倍粥', group_id: 2 }]);
});

// ---------------------------------------------------------------- 預設單位

test('預設單位剛好一個，不能停用或刪除', { tag: '@ADM-54' }, async ({ page, mff }) => {
  const admin = await mff.admin();
  const standard = async () => (await admin.draft()).units.filter((unit) => unit.default).map((unit) => unit.id);
  const unit = await admin.unit('新單位');
  await enterConsole(page, mff);
  await change(page, () => item(page, '單位', 2).standard.check());
  await expect(item(page, '單位', 1).standard).not.toBeChecked();
  expect(await standard()).toEqual([2]);

  await item(page, '單位', 2).disabled.click();
  await expect(page.getByText('預設單位不能停用')).toBeVisible();
  await change(page, () => item(page, '單位', 3).disabled.check());
  await item(page, '單位', 3).standard.click();
  await expect(page.getByText('停用的單位不能設成預設')).toBeVisible();
  expect(await standard()).toEqual([2]);

  await change(page, () => item(page, '單位', unit).standard.check());
  await asked(page, () => item(page, '單位', unit).remove.click());
  await expect(page.getByText('預設單位不能刪除')).toBeVisible();
  expect(await standard()).toEqual([unit]);
  await admin.published('units');
  const { units } = (await (await mff.phone(MEI)).catalog()).units.content;
  expect(units.filter((u: any) => u.default)).toMatchObject([{ id: unit, disabled: false }]);
});

test('勾選或選單沒有存成功時，回到實際存著的樣子', { tag: '@ADM-55' }, async ({ page, mff }) => {
  const admin = await mff.admin();
  await admin.do('PATCH', '/units/3', { disabled: true });
  await enterConsole(page, mff);
  const before = await admin.draft();

  await item(page, '單位', 1).disabled.click();
  await expect(page.getByText('預設單位不能停用')).toBeVisible();
  await expect(item(page, '單位', 1).disabled).not.toBeChecked();

  await item(page, '單位', 3).standard.click();
  await expect(page.getByText('停用的單位不能設成預設')).toBeVisible();
  await expect(item(page, '單位', 3).standard).not.toBeChecked();
  await expect(item(page, '單位', 1).standard).toBeChecked();

  mff.offline();
  await item(page, '食材', 1).group.selectOption('2');
  await expect(page.getByText('連不上後端')).toBeVisible();
  await expect(item(page, '食材', 1).group).toHaveValue('1');
  await item(page, '食材', 1).disabled.click();
  await expect(item(page, '食材', 1).disabled).not.toBeChecked();
  mff.online();
  expect(await admin.draft()).toEqual(before);
  await expect(section(page, '食材').getByRole('row')).toHaveCount(before.foods.filter((food) => food.group_id === 1).length + 1);
});
