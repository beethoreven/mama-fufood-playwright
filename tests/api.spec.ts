import { randomUUID } from 'node:crypto';
import { ADMIN, LIN, MEI, OUTSIDER, SECOND, enterConsole, expect, googleCredential, googleId, openReport, openTab, test, type Admin } from './app.ts';

const V1 = '/mama-fufood/api/v1';
const CONSOLE = '/mama-fufood/api/admin';

// ---------------------------------------------------------------- 登入通行證

test('用 Google 憑證換 180 天的通行證，兩者都不存', { tag: '@API-7' }, async ({ mff }) => {
  const phone = await mff.phone(MEI);
  expect(phone.expires * 1000 - Date.now()).toBeGreaterThan(180 * 86_400_000 - 60_000);
  expect(phone.expires * 1000 - Date.now()).toBeLessThan(180 * 86_400_000 + 60_000);
  await phone.checked();
  await phone.sent();
  const stored = JSON.stringify(await mff.everything());
  expect(stored).not.toContain(phone.pass);
  expect(stored).not.toContain(googleCredential(MEI));
  for (const credential of ['不是憑證', undefined]) {
    const refused = await (await mff.caller(credential && encodeURIComponent(credential))).post(`${V1}/session`);
    expect([refused.status(), (await refused.json()).code]).toEqual([401, 'invalid_token']);
  }
});

// ---------------------------------------------------------------- 每日檢查

test('每一份公用資料的三種回答，停用的也在裡面', { tag: '@API-16' }, async ({ mff }) => {
  const phone = await mff.phone(MEI);
  const seed = await phone.catalog();
  const admin = await mff.admin();
  await admin.do('PATCH', '/foods/1', { disabled: true });
  await admin.do('PUT', '/app-config', { dataset_notice: '請先更新 App' });
  const version = await admin.published('food_list');
  const ask = async (datasets: Record<string, unknown>) => phone.checked({ datasets });

  const upToDate = await ask({ food_list: { version, formats: [1] }, units: { version: seed.units.version, formats: [1, 2] } });
  expect(upToDate.datasets).toEqual({ food_list: { status: 'up_to_date', version, format_version: 1 }, units: { status: 'up_to_date', version: seed.units.version, format_version: 1 } });
  expect(upToDate).not.toHaveProperty('notice');

  const { groups, foods } = seed.food_list.content;
  const latest = { status: 'updated', version, format_version: 1, content: { groups, foods: foods.map((food: any) => (food.id === 1 ? { ...food, disabled: true } : food)) } };
  for (const old of [seed.food_list.version, null]) expect((await ask({ food_list: { version: old, formats: [1] } })).datasets, `手機上是 ${old}`).toEqual({ food_list: latest });

  const unreadable = await ask({ food_list: { version: null, formats: [2] }, units: { version: null, formats: [1] }, recipes: { version: null, formats: [1] } });
  expect(unreadable.datasets).toEqual({ food_list: { status: 'app_update_required', version, format_version: 1 }, units: seed.units });
  expect(unreadable.notice).toBe('請先更新 App');
});

test('檢查的內容格式不對，都回 400', { tag: '@API-19' }, async ({ mff }) => {
  const phone = await mff.phone(MEI);
  const one = { version: null, formats: [1] };
  const many = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`d${i}`, one]));
  const wrong: Record<string, unknown>[] = [
    ...['1.0', '1.0.0.0', '100.0.0', '1.0.10', 'v1.0.0', '', 130, null].map((app_version) => ({ app_version })),
    ...['windows', 'Android', '', null].map((platform) => ({ platform })),
    ...['x', [], null, many(21), { units: null }, { units: 'x' }].map((datasets) => ({ datasets })),
    ...['1'.repeat(21), 20261201].map((version) => ({ datasets: { units: { version, formats: [1] } } })),
    ...[undefined, [], 1, ['1'], [true], [1.5], Array(21).fill(1)].map((formats) => ({ datasets: { units: { version: null, formats } } })),
  ];
  for (const change of wrong) expect((await phone.check(change)).status(), JSON.stringify(change).slice(0, 120)).toBe(400);
  for (const data of ['[]', '"x"', '{', ''].map((text) => Buffer.from(text))) expect((await phone.api.post(`${V1}/check`, { data, headers: { 'Content-Type': 'application/json' } })).status(), String(data)).toBe(400);
  const atTheLimit = { ...many(19), units: { version: '1'.repeat(20), formats: Array(20).fill(1) } };
  expect((await phone.check({ app_version: '99.99.9', platform: 'ios', datasets: atTheLimit })).status()).toBe(200);
});

test('檢查的內容不寫進資料庫', { tag: '@API-20' }, async ({ mff }) => {
  const phone = await mff.phone(MEI);
  const before = await mff.everything();
  await phone.checked({ app_version: '1.2.3', datasets: { units: { version: '20261201000000', formats: [1] } } });
  expect(await mff.everything()).toEqual(before);
});

// ---------------------------------------------------------------- 意見回饋

test('Email 取自通行證，不看內容裡寫的', { tag: '@API-21' }, async ({ page, mff }) => {
  const reply = await (await mff.phone(MEI)).send({ description: '我是誰', email: LIN });
  expect([reply.status(), (await reply.json()).status]).toEqual([201, 'received']);
  await enterConsole(page, mff);
  await openTab(page, '意見回饋');
  const opened = await openReport(page, '我是誰');
  await expect(opened).toContainText(MEI);
  await expect(opened).not.toContainText(LIN);
});

test('同時送出時一樣最多收 3 則，同一則只留一則', { tag: '@API-56' }, async ({ mff }) => {
  const [mei, lin] = [await mff.phone(MEI), await mff.phone(LIN)];
  for (const phone of [mei, lin]) await phone.checked();
  // 鎖住寫入：全部的請求都查完資料、等著要存的時候，才一起放行。
  const together = async (sends: () => ReturnType<typeof mei.send>[]) => {
    const release = await mff.lock('LOCK TABLE feedback IN SHARE ROW EXCLUSIVE MODE');
    const replies = sends();
    await mff.stuck(...replies);
    await release();
    return (await Promise.all(replies)).map((reply) => reply.status()).sort();
  };
  expect(await together(() => [1, 2, 3, 4, 5].map((n) => mei.send({ description: `第 ${n} 則` })))).toEqual([201, 201, 201, 429, 429]);
  const id = randomUUID();
  expect(await together(() => [lin.send({ id }), lin.send({ id })])).toEqual([200, 201]);
  expect(await mff.sql('SELECT email, count(*) FROM feedback GROUP BY 1 ORDER BY 1')).toEqual([[LIN, 1], [MEI, 3]]);
});

test('意見回饋每個欄位的格式與上限', { tag: '@API-24' }, async ({ mff }) => {
  const nested = (levels: number): unknown => (levels === 1 ? [] : [nested(levels - 1)]);
  const wrong: Record<string, unknown[]> = {
    id: ['1', randomUUID().toUpperCase(), '12345678-1234-1234-8234-123456789abc', null], install_id: ['x', null],
    kind: ['praise', '', null], description: ['', '   ', '字'.repeat(1001), 5], app_version: ['1.0', 'x', null],
    device_time: ['', 'x'.repeat(41), null], build_number: ['', '1'.repeat(13), 13], device_model: ['', 'x'.repeat(101), null], os_version: ['', 'x'.repeat(101), null],
    snapshot: [null, [], 'x', { text: 'x'.repeat(64 * 1024) }, { deep: nested(32) }],
  };
  // 每個帳號每天只能試送 20 次，每個欄位用一個帳號。
  for (const [field, values] of Object.entries(wrong)) {
    const phone = await mff.phone(`${field}@example.com`);
    for (const value of values) expect((await phone.send({ [field]: value })).status(), `${field}：${JSON.stringify(value)?.slice(0, 60)}`).toBe(400);
  }
  expect(await mff.sql('SELECT count(*) FROM feedback')).toEqual([[0]]);

  const reply = await (await mff.phone(MEI)).send({
    kind: 'problem', description: '👨‍👩‍👧'.repeat(1000), device_time: 'x'.repeat(40), build_number: '1'.repeat(12), device_model: 'x'.repeat(100), os_version: 'x'.repeat(100),
    snapshot: { deep: nested(31), text: 'x'.repeat(63 * 1024) },
  });
  expect(reply.status(), await reply.text()).toBe(201);
});

test('不存 IP 與 Google 帳號編號', { tag: '@API-31' }, async ({ mff }) => {
  const phone = await mff.phone(MEI);
  await phone.checked();
  await phone.sent({ kind: 'problem' });
  expect((await phone.leaveEverywhere()).status()).toBe(200);
  await (await mff.admin()).do('GET', '/feedback');
  const stored = JSON.stringify(await mff.everything());
  expect(stored).toContain(MEI);
  for (const secret of [googleId(MEI), googleId(ADMIN), '127.0.0.1']) expect(stored).not.toContain(secret);
});

// ---------------------------------------------------------------- 舊匯出檔的轉換

/** App 1.0.0 以前（第 0 版）匯出的資料。 */
const oldExport = () => ({
  format_version: 0, settings: { week_start: 'sunday', theme: 'dark' },
  babies: [
    {
      seq: 1, name: '小寶 👶',
      records: [
        {
          id: randomUUID(), time: '2026-10-23T03:30:00Z', tz_offset: '+08:00', food_id: 12, prepared_amount: 30, prepared_unit_id: 1, eaten_amount: 25.5, eaten_unit_id: 1,
          allergy: 'next_day', reaction: 'like', note: '第一次吃\n很喜歡', photos: [`photos/${randomUUID()}.jpg`], created_at: '2026-10-23T03:31:12.345Z', updated_at: '2026-10-23T03:31:12.345Z',
        },
        {
          id: randomUUID(), time: '2026-10-24T11:05:00Z', tz_offset: '-05:00', food_id: 3, prepared_amount: 999.99, prepared_unit_id: 4, eaten_amount: 0, eaten_unit_id: 3,
          allergy: null, reaction: null, note: '', photos: [], created_at: '2026-10-24T11:06:00.000Z', updated_at: '2026-10-24T12:00:01.002Z',
        },
      ],
    },
    { seq: 3, name: '二寶', records: [] },
  ],
});

test('舊格式轉成最新的，內容照原樣', { tag: '@API-51' }, async ({ mff }) => {
  const old = oldExport();
  const reply = await (await mff.phone(MEI)).convert(old);
  expect(reply.status(), await reply.text()).toBe(200);
  const babies = old.babies.map((baby) => ({ ...baby, records: baby.records.map((record) => ({ ...record, digestive: null })) }));
  expect(await reply.json()).toEqual({ format_version: 1, missing: [], data: { ...old, format_version: 1, babies } });
});

test('轉換前後都不保存，也不記錄內容', { tag: '@API-52' }, async ({ mff }) => {
  const phone = await mff.phone(MEI);
  await phone.checked();
  const before = await mff.everything();
  const secret = '只有我知道的事';
  const good = oldExport();
  good.babies[0].records[0].note = secret;
  expect((await phone.convert(good)).status()).toBe(200);
  const bad = oldExport();
  bad.babies[0].name = secret.repeat(5);
  expect((await phone.convert(bad)).status()).toBe(422);
  expect(await mff.everything()).toEqual(before);
  expect(await mff.log()).not.toContain(secret);
});

// ---------------------------------------------------------------- 後台的登入

test('後台的登入每個帳號每天最多試 30 次', { tag: '@API-33' }, async ({ mff }) => {
  const nobody = await mff.caller();
  const attempt = async (email: string) => (await nobody.post(`${CONSOLE}/login`, { data: { credential: googleCredential(email) } })).status();
  for (let i = 0; i < 30; i++) expect(await attempt(OUTSIDER)).toBe(403);
  expect(await attempt(OUTSIDER)).toBe(429);
  expect(await attempt(ADMIN), '別的帳號照常').toBe(200);
  expect((await nobody.post(`${CONSOLE}/login`, { data: { credential: '不是憑證' } })).status()).toBe(401);
  expect(JSON.stringify(await mff.everything()), '不是管理員的人沒有留下任何紀錄').not.toContain(OUTSIDER);
});

for (const { what, created, seen, status } of [
  { what: '89 天沒用，還能用', created: 89, seen: 89, status: 200 },
  { what: '91 天沒用，過期', created: 91, seen: 91, status: 401 },
  { what: '登入 179 天、一直有用，還能用', created: 179, seen: 0, status: 200 },
  { what: '登入 181 天、一直有用，過期', created: 181, seen: 0, status: 401 },
]) {
  test(`管理員的登入狀態：${what}`, { tag: '@API-34' }, async ({ mff }) => {
    const admin = await mff.admin();
    expect(JSON.stringify(await mff.everything()), '資料庫只存雜湊').not.toContain(admin.token);
    await mff.sql('UPDATE sessions SET created_at = now() - make_interval(days => %s), last_seen_at = now() - make_interval(days => %s)', [created, seen]);
    await mff.forget();
    expect((await admin.call('GET', '/me')).status()).toBe(status);
  });
}

for (const { how, end } of [
  { how: '移除管理員', end: (first: Admin) => first.do('DELETE', `/admins/${SECOND}`) },
  { how: '登出', end: (_first: Admin, second: Admin) => second.do('POST', '/logout') },
  { how: '登出所有裝置', end: (_first: Admin, second: Admin) => second.do('POST', '/logout-all') },
]) {
  test(`還在處理中的請求，不會讓作廢的登入狀態繼續能用：${how}`, { tag: '@API-58' }, async ({ mff }) => {
    const [first, second] = await mff.admins();
    const check = await mff.pause();
    const early = second.call('GET', '/me');
    await check.reached();
    await end(first, second);
    await check.resume();
    await early;
    expect((await second.call('GET', '/me')).status()).toBe(401);
  });
}

// ---------------------------------------------------------------- 公用資料

test('後端重新啟動，不會蓋掉後台改過的內容', { tag: '@API-63' }, async ({ mff }) => {
  const admin = await mff.admin();
  const count = async () => (await mff.sql('SELECT (SELECT count(*) FROM food_groups), (SELECT count(*) FROM foods), (SELECT count(*) FROM units)'))[0];
  expect(await count(), '第一次放入的').toEqual([11, 105, 5]);
  await admin.do('PATCH', '/foods/1', { name: '米粥' });
  await admin.do('PATCH', '/units/5', { disabled: true });
  await admin.group('新分組');
  const version = await admin.published('food_list');
  await admin.do('PATCH', '/foods/2', { name: '草稿' });
  await admin.do('PUT', '/app-config', { min_app_version: '3.0.0', force_reason: '原因' });
  const before = await mff.everything();

  await mff.restart();
  expect(await mff.everything()).toEqual(before);
  const phone = await mff.phone(MEI);
  const { food_list } = await phone.catalog();
  expect(food_list.version).toBe(version);
  expect(food_list.content.foods.slice(0, 2).map((food: any) => food.name)).toEqual(['米粥', '糙米粥']);
  expect((await phone.checked()).min_app_version).toBe('3.0.0');
});

test('兩位管理員同時發布同一份草稿，只產生一個新的版本', { tag: '@API-57' }, async ({ mff }) => {
  const [first, second] = await mff.admins();
  await first.do('PATCH', '/foods/1', { name: '米粥' });
  const release = await mff.lock('LOCK TABLE dataset_releases IN SHARE MODE');
  const both = [first.publish('food_list'), second.publish('food_list')];
  await mff.stuck(...both);
  await release();
  const replies = await Promise.all(both);
  expect(replies.map((reply) => reply.status()).sort()).toEqual([200, 400]);
  const answers = await Promise.all(replies.map((reply) => reply.json()));
  expect(answers.find((a) => a.error)?.error).toContain('沒有要發布的修改');
  expect(await mff.sql("SELECT count(*) FROM dataset_releases WHERE dataset = 'food_list'"), '原本的加上新的').toEqual([[2]]);
  expect((await (await mff.phone(MEI)).catalog()).food_list.version).toBe(answers.find((a) => a.version).version);
});

for (const { what, dataset, change, add } of [
  { what: '分組與食材', dataset: 'food_list', change: '/foods/1', add: (admin: Admin) => [admin.group('新分組').then((id) => `/groups/${id}`), admin.food(1, '新食材').then((id) => `/foods/${id}`)] },
  { what: '單位', dataset: 'units', change: '/units/2', add: (admin: Admin) => [admin.unit('新單位').then((id) => `/units/${id}`)] },
] as const) {
  test(`發布到一半時新增的${what}，不算發布過`, { tag: '@API-60' }, async ({ mff }) => {
    const [first, second] = await mff.admins();
    await first.do('PATCH', change, { name: '改過' });
    // 發布讀完草稿、要寫入新版本的時候停住，另一位在這時新增。
    const release = await mff.lock('LOCK TABLE dataset_releases IN SHARE MODE');
    const publishing = first.publish(dataset);
    await mff.stuck(publishing);
    const adding = add(second);
    await mff.stuck(publishing, ...adding);
    await release();
    expect((await publishing).status()).toBe(200);
    const added = await Promise.all(adding);
    const { content } = (await (await mff.phone(MEI)).catalog())[dataset];
    expect(JSON.stringify(content), '不在這個版本裡').not.toMatch(/新分組|新食材|新單位/);
    for (const path of added) expect((await second.call('DELETE', path)).status(), `還能刪除 ${path}`).toBe(200);
  });
}

for (const { how, race } of [
  { how: '設成不同的預設', race: (first: Admin, second: Admin) => [first.call('PATCH', '/units/2', { default: true }), second.call('PATCH', '/units/3', { default: true })] },
  { how: '一位設成預設、另一位停用它', race: (first: Admin, second: Admin) => [first.call('PATCH', '/units/2', { default: true }), second.call('PATCH', '/units/2', { disabled: true })] },
  { how: '一位設成預設、另一位刪除它', race: (first: Admin, second: Admin) => [first.call('PATCH', '/units/6', { default: true }), second.call('DELETE', '/units/6')] },
]) {
  test(`兩位管理員同時改單位，預設還是剛好一個：${how}`, { tag: '@API-61' }, async ({ mff }) => {
    const [first, second] = await mff.admins();
    await first.do('PATCH', '/units/1', { name: '公克' });
    expect(await first.unit('新單位')).toBe(6);
    const release = await mff.lock('SELECT 1 FROM units FOR UPDATE');
    const both = race(first, second);
    await mff.stuck(...both);
    await release();
    const statuses = (await Promise.all(both)).map((reply) => reply.status());
    expect(statuses.every((status) => status === 200 || status === 400), String(statuses)).toBe(true);
    const standard = (await first.draft()).units.filter((unit) => unit.default);
    expect(standard.map((unit) => [unit.name, unit.disabled]), '剛好一個，而且沒有停用').toEqual([[expect.any(String), false]]);
    expect((await first.publish('units')).status(), '還能發布').toBe(200);
  });
}

test('名稱的長度與圖示', { tag: '@API-43' }, async ({ mff }) => {
  const admin = await mff.admin();
  const family = '👨‍👩‍👧';
  const kinds = [
    { path: '/groups', limit: 6, rest: { emoji: '🍚' }, list: 'groups' },
    { path: '/foods', limit: 3, rest: { emoji: '🍚', group_id: 1 }, list: 'foods' },
    { path: '/units', limit: 4, rest: {}, list: 'units' },
  ] as const;
  for (const { path, limit, rest, list } of kinds) {
    const before = await admin.draft();
    const wrong: Record<string, unknown>[] = ['', '   ', '字'.repeat(limit + 1), family.repeat(limit + 1), 5, null].map((name) => ({ ...rest, name }));
    if ('emoji' in rest) wrong.push(...['🍚🍚', '', ' ', 5, null].map((emoji) => ({ ...rest, name: '好', emoji })));
    for (const body of wrong) {
      expect.soft((await admin.call('POST', path, body)).status(), `新增 ${path} ${JSON.stringify(body)}`).toBe(400);
      expect.soft((await admin.call('PATCH', `${path}/1`, body)).status(), `修改 ${path} ${JSON.stringify(body)}`).toBe(400);
    }
    expect(await admin.draft()).toEqual(before);

    const emoji = 'emoji' in rest ? { emoji: ` ${family} ` } : {};
    await admin.do('PATCH', `${path}/1`, { name: family.repeat(limit), ...emoji });
    const { id } = await admin.do('POST', path, { ...rest, name: ` ${'字'.repeat(limit)} `, ...emoji });
    const saved = (await admin.draft())[list];
    expect(saved.find((x) => x.id === 1)).toMatchObject({ name: family.repeat(limit), ...('emoji' in rest ? { emoji: family } : {}) });
    expect(saved.find((x) => x.id === id)).toMatchObject({ name: '字'.repeat(limit), ...('emoji' in rest ? { emoji: family } : {}) });
  }
});

test('排序不是 0～100000 的整數，回 400', { tag: '@API-46' }, async ({ mff }) => {
  const admin = await mff.admin();
  const before = await admin.draft();
  const create = { '/groups': { name: '新的', emoji: '🍚' }, '/foods': { name: '新的', emoji: '🍚', group_id: 1 }, '/units': { name: '新的' } };
  for (const [path, body] of Object.entries(create)) {
    for (const sort of ['5', 1.5, true, null, -1, 100_001]) {
      expect.soft((await admin.call('PATCH', `${path}/1`, { sort })).status(), `修改 ${path} ${sort}`).toBe(400);
      expect.soft((await admin.call('POST', path, { ...body, sort })).status(), `新增 ${path} ${sort}`).toBe(400);
    }
  }
  expect(await admin.draft()).toEqual(before);
  for (const path of Object.keys(create)) for (const sort of [0, 100_000]) await admin.do('PATCH', `${path}/1`, { sort });
});
