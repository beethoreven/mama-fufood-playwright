// 案例共用的東西：每個案例一份全新的後端（Mff），以及使用者在網站、後台、手機上做得到的動作。

import { expect, test as base, type APIRequestContext, type APIResponse, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { BackendProcess, Drive, Relay, Site, type CloudFile, type Rule } from './service.ts';

export { expect };

/** 第一位管理員，由後端的設定指定。 */
export const ADMIN = 'admin@example.com';
export const SECOND = 'second@example.com';
/** 不是管理員的人。 */
export const OUTSIDER = 'someone@example.com';
/** Google 的憑證已經過期的人。 */
export const EXPIRED = 'expired-login@example.com';
/** 用 App 的兩個人。 */
export const MEI = 'mei@example.com';
export const LIN = 'lin@example.com';

const APP = '/mama-fufood';

export type Json = Record<string, unknown>;

// ---------------------------------------------------------------- 測試用的內容

/** App 送出的一則意見回饋。 */
export function report(change: Json = {}): Json {
  return {
    id: randomUUID(), kind: 'suggestion', description: '很好用', device_time: '2026-12-01T12:00:00+08:00', install_id: randomUUID(),
    app_version: '3.10.0', build_number: '3100', device_model: 'Pixel 9', os_version: 'Android 16', snapshot: { settings: { theme: 'system' }, babies: 1, records: 3 }, ...change,
  };
}

/** App 附的記錄檔。 */
export const logBundle = (bundle: unknown = { logs: [{ t: '2026-12-01T12:00:00', lv: 'info', c: 'auth.signed_in' }], logcat: '', exit_reasons: [], native_crash: null }): string =>
  gzipSync(typeof bundle === 'string' ? bundle : JSON.stringify(bundle)).toString('base64');

// ---------------------------------------------------------------- 直接呼叫 API 的人

async function answer(reply: APIResponse, what: string): Promise<any> {
  expect(reply.ok(), `${what}：${reply.status()} ${await reply.text()}`).toBe(true);
  return reply.json();
}

/** 公用資料的兩份：副食品清單（分組與食材）、單位。 */
export type Dataset = 'food_list' | 'units';

/** 登入了 App 的一支手機。 */
export class Phone {
  constructor(readonly api: APIRequestContext, readonly pass: string, readonly expires: number) {}

  /** 每日檢查。沒說的話，手機上什麼公用資料都還沒有。 */
  check(change: Json = {}): Promise<APIResponse> {
    const datasets = { food_list: { version: null, formats: [1] }, units: { version: null, formats: [1] } };
    return this.api.post(`${APP}/api/v1/check`, { data: { app_version: '3.10.0', platform: 'android', datasets, ...change } });
  }

  /** 每日檢查的回答。 */
  async checked(change: Json = {}): Promise<any> { return answer(await this.check(change), '每日檢查'); }

  /** 現在拿得到的公用資料：兩份的版本與內容。 */
  async catalog(): Promise<Record<Dataset, { version: string; content: any }>> { return (await this.checked()).datasets; }

  /** 送出一則意見回饋。 */
  send(change: Json = {}): Promise<APIResponse> { return this.api.post(`${APP}/api/v1/feedback`, { data: report(change) }); }
  async sent(change: Json = {}): Promise<any> { return answer(await this.send(change), '送出意見回饋'); }

  /** 匯入舊版的匯出檔：把裡面的資料壓縮後送去轉換。 */
  convert(data: unknown): Promise<APIResponse> {
    return this.api.post(`${APP}/api/v1/convert`, { data: gzipSync(JSON.stringify(data)), headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' } });
  }

  /** 登出所有裝置。 */
  leaveEverywhere(): Promise<APIResponse> { return this.api.post(`${APP}/api/v1/session/revoke-all`); }
}

/** 直接呼叫後台 API 的管理員，準備資料用。 */
export class Admin {
  constructor(readonly api: APIRequestContext, readonly token: string) {}

  call(method: string, path: string, data?: unknown): Promise<APIResponse> { return this.api.fetch(`${APP}/api/admin${path}`, { method, data }); }
  async do(method: string, path: string, data?: unknown): Promise<any> { return answer(await this.call(method, path, data), `${method} ${path}`); }

  async group(name: string, emoji = '🍽️'): Promise<number> { return (await this.do('POST', '/groups', { name, emoji })).id; }
  async food(group_id: number, name: string, emoji = '🥕'): Promise<number> { return (await this.do('POST', '/foods', { group_id, name, emoji })).id; }
  async unit(name: string): Promise<number> { return (await this.do('POST', '/units', { name })).id; }

  publish(dataset: Dataset): Promise<APIResponse> { return this.call('POST', `/publish/${dataset}`); }
  async published(dataset: Dataset): Promise<string> { return (await answer(await this.publish(dataset), `發布 ${dataset}`)).version; }
  /** 後台編輯中的公用資料。 */
  async draft(): Promise<{ groups: any[]; foods: any[]; units: any[] }> { return (await this.do('GET', '/overview')).draft; }
  async audit(): Promise<{ actor: string; action: string; target: string; result: string }[]> { return (await this.do('GET', '/audit')).items; }
}

// ---------------------------------------------------------------- 一份全新的後端

type Requests = { newContext(options: object): Promise<APIRequestContext> };

export class Mff {
  #port = 0;
  #contexts: APIRequestContext[] = [];

  constructor(readonly site: Site, readonly relay: Relay, readonly drive: Drive, readonly backend: BackendProcess, readonly requests: Requests) {}

  async open(): Promise<void> {
    this.#port = (await this.backend.ask<{ port: number }>({ do: 'reset' })).port;
    Object.assign(this.relay, { seen: [], rule: () => undefined, target: this.#port });
    Object.assign(this.site, { seen: [], rule: () => undefined, files: {}, config: {} });
    this.drive.reset();
  }

  async close(): Promise<void> { for (const context of this.#contexts) await context.dispose(); }

  // ------------------------------------------------------------ 後端的狀況

  /** 後端連不上：瀏覽器連過去就斷線。 */
  offline(): void { this.relay.target = null; }
  online(): void { this.relay.target = this.#port; }
  /** 後端重新啟動，例如部署了新版：記憶體清空，資料庫不動。 */
  async restart(): Promise<void> { await this.backend.ask({ do: 'restart' }); }
  async config(change: Json): Promise<void> { await this.backend.ask({ do: 'config', change }); }
  async database(up: boolean): Promise<void> { await this.backend.ask({ do: 'database', up }); }
  /** 快取能不能重新載入。 */
  async cache(works: boolean): Promise<void> { await this.backend.ask({ do: 'cache', works }); }
  /** App 最新的 Release。 */
  async release(version: string): Promise<void> { await this.backend.ask({ do: 'release', version }); }
  /** 後端到現在為止的紀錄。 */
  async log(): Promise<string> { return (await this.backend.ask<{ text: string }>({ do: 'log' })).text; }

  // ------------------------------------------------------------ 讓兩個請求真的撞在一起

  /** 執行一段 SQL，先不結束交易：它鎖住的東西，別的請求都要等。呼叫回傳的函式才放行。 */
  async lock(text: string, values: unknown[] = []): Promise<() => Promise<void>> {
    await this.backend.ask({ do: 'hold', text, values });
    return async () => { await this.backend.ask({ do: 'let-go' }); };
  }

  /** 等到這幾個請求全部都卡住（在等鎖），或已經做完；至少要有一個真的卡住。 */
  async stuck(...requests: Promise<unknown>[]): Promise<void> {
    let done = 0;
    for (const request of requests) void request.then(() => { done += 1; }, () => { done += 1; });
    await expect.poll(async () => {
      const { count } = await this.backend.ask<{ count: number }>({ do: 'waiting' });
      return count > 0 && count + done >= requests.length;
    }, '每個請求都停在等鎖的地方，或已經做完').toBe(true);
  }

  /** 下一個確認管理員身分的請求，查完資料庫、還沒回答之前先停住。 */
  async pause(): Promise<{ reached: () => Promise<void>; resume: () => Promise<void> }> {
    await this.backend.ask({ do: 'pause' });
    return { reached: async () => { await this.backend.ask({ do: 'paused' }); }, resume: async () => { await this.backend.ask({ do: 'resume' }); } };
  }

  // ------------------------------------------------------------ 直接看資料庫

  async sql(text: string, values: unknown[] = []): Promise<any[][]> { return (await this.backend.ask<{ rows: any[][] }>({ do: 'sql', text, values })).rows; }

  /** 直接改了資料庫之後，讓後端不要再用記得的登入狀態。 */
  async forget(): Promise<void> { await this.backend.ask({ do: 'forget' }); }

  /** 每一張表的全部內容。 */
  async everything(): Promise<Record<string, string[]>> {
    const tables = await this.sql("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1");
    const found: Record<string, string[]> = {};
    for (const [name] of tables) found[name] = (await this.sql(`SELECT t::text FROM "${name}" t ORDER BY 1`)).map(([row]) => row);
    return found;
  }

  /** 直接放一則意見回饋：很久以前收下的，或內容不正常的。 */
  async stored(row: { id?: string; received_at?: string; email?: string; kind?: string; description?: string; app_version?: string; device_model?: string; snapshot?: string; attachment?: Buffer | null }): Promise<string> {
    const { id = randomUUID(), received_at = new Date().toISOString(), email = MEI, kind = 'problem', description = '舊資料', app_version = '1.0.0', device_model = '舊手機', snapshot = '{}', attachment = null } = row;
    await this.sql(
      `INSERT INTO feedback (id, received_at, email, kind, description, device_time, install_id, app_version, build_number, device_model, os_version, snapshot, attachment, attachment_bytes)
       VALUES (%s, %s, %s, %s, %s, 'x', 'x', %s, '1', %s, 'x', %s::jsonb, decode(%s, 'hex'), %s)`,
      [id, received_at, email, kind, description, app_version, device_model, snapshot, attachment?.toString('hex') ?? null, attachment?.length ?? 0]);
    return id;
  }

  // ------------------------------------------------------------ 直接呼叫後端

  /** 帶著某個憑證呼叫；什麼都不給就是沒登入的人。 */
  async caller(token?: string): Promise<APIRequestContext> {
    const context = await this.requests.newContext({
      baseURL: `http://127.0.0.1:${this.#port}`,
      extraHTTPHeaders: token ? { Authorization: `Bearer ${token}` } : {},
      storageState: { cookies: [], origins: [] },
    });
    this.#contexts.push(context);
    return context;
  }

  /** 在 App 用 Google 登入。 */
  async phone(email: string): Promise<Phone> {
    const reply = await (await this.caller(googleCredential(email))).post(`${APP}/api/v1/session`);
    const { token, expires_at } = await answer(reply, `${email} 在 App 登入`);
    return new Phone(await this.caller(token), token, expires_at);
  }

  /** 管理員登入後台，不經過畫面。 */
  async admin(email = ADMIN): Promise<Admin> {
    const reply = await (await this.caller()).post(`${APP}/api/admin/login`, { data: { credential: googleCredential(email) } });
    const { token } = await answer(reply, `${email} 登入後台`);
    return new Admin(await this.caller(token), token);
  }

  /** 第一位管理員，加上第二位。 */
  async admins(): Promise<[Admin, Admin]> {
    const first = await this.admin();
    await first.do('POST', '/admins', { email: SECOND });
    return [first, await this.admin(SECOND)];
  }
}

/** 假的 Google 憑證，跟網頁上那個假按鈕給的一樣。 */
export const googleId = (email: string): string => `google-id-${email}`;
export const googleCredential = (email: string): string => `tok:${googleId(email)}:${email}`;

// ---------------------------------------------------------------- 準備步驟

type Fixtures = {
  mff: Mff;
  /** 瀏覽器連到這台電腦以外的網址，以及網頁的程式錯誤。一個都不該有。 */
  outside: string[];
  /** 另外一個人的瀏覽器（登入狀態各自獨立）。 */
  visitor: () => Promise<Page>;
};
type Shared = { stage: { site: Site; relay: Relay; drive: Drive; backend: BackendProcess } };

/** 瀏覽器連到這台電腦以外的網址，還有網頁裡沒有接住的程式錯誤，都記下來。 */
function watch(context: BrowserContext, outside: string[]): void {
  context.on('weberror', (error) => { outside.push(`程式錯誤：${error.error().message}`); });
  context.on('request', (request) => {
    const url = new URL(request.url());
    if (/^(https?|wss?):$/.test(url.protocol) && url.hostname !== '127.0.0.1') outside.push(request.url());
  });
}

export const test = base.extend<Fixtures, Shared>({
  stage: [async ({}, use) => {
    const relay = new Relay();
    const drive = new Drive();
    const site = new Site(relay, drive);
    await relay.open();
    await drive.open();
    await site.open();
    const backend = new BackendProcess(site.origin);
    await use({ site, relay, drive, backend });
    await backend.end();
    await site.close();
    await relay.close();
    await drive.close();
  }, { scope: 'worker' }],
  mff: [async ({ stage, playwright }, use) => {
    const mff = new Mff(stage.site, stage.relay, stage.drive, stage.backend, playwright.request);
    await mff.open();
    await use(mff);
    await mff.close();
  }, { auto: true }],
  outside: async ({}, use) => {
    const outside: string[] = [];
    await use(outside);
    expect(outside, '瀏覽器不能連到這台電腦以外的網址，網頁也不能有程式錯誤').toEqual([]);
  },
  context: async ({ context, outside, mff: _mff }, use) => {
    watch(context, outside);
    await use(context);
  },
  visitor: async ({ browser, outside, mff: _mff }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async () => {
      const context = await browser.newContext();
      watch(context, outside);
      contexts.push(context);
      return context.newPage();
    });
    for (const context of contexts) await context.close();
  },
});

// ---------------------------------------------------------------- 等待

/** 某一種請求的第一個先不放行；呼叫回傳的函式才放行，或讓它斷線。 */
export function stall(target: { rule: Rule }, matches: (method: string, url: string) => boolean): (verdict?: 'drop') => void {
  let release!: (verdict?: 'drop') => void;
  const decided = new Promise<'drop' | undefined>((done) => { release = done; });
  let held = false;
  let dropped = false;
  target.rule = async ({ method, url }) => {
    if (method === 'OPTIONS' || !matches(method, url)) return undefined;
    if (held) return dropped ? 'drop' : undefined; // 斷線之後，瀏覽器會自己再連一次
    held = true;
    const verdict = await decided;
    dropped = verdict === 'drop';
    return verdict;
  };
  return release;
}

/** 確認「沒有變」之前，讓網頁把剛收到的回應處理完。 */
export const settle = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>((done) => { setTimeout(done, 100); }));

// ---------------------------------------------------------------- 首頁

export const googleButton = (page: Page): Locator => page.getByRole('button', { name: '使用 Google 帳號登入' });
export const consoleLink = (page: Page): Locator => page.getByRole('link', { name: '管理後台' });

/** 在首頁的 Google 登入選一個帳號。 */
export async function signIn(page: Page, email: string): Promise<void> {
  await page.getByLabel('假的 Google 帳號').fill(email);
  await googleButton(page).click();
}

/** 這個瀏覽器替網站存著的全部東西。 */
export const kept = (page: Page): Promise<string[]> => page.evaluate(() => Object.values({ ...localStorage, ...sessionStorage }));

// ---------------------------------------------------------------- 看雲端的備份

/** 雲端硬碟裡的一個檔案，跟 App 上傳的一樣。 */
export const cloudFile = (name: string, body: unknown, props: Record<string, string> = {}, hidden = true): CloudFile => ({
  id: `file-${randomUUID()}`, name, hidden, props, created: '2026-12-01T00:00:00.000Z', body: Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)),
});
/** 看得到的資料夾裡的一個檔案：圖片或影片。 */
export const cloudMedia = (name: string, body: Buffer = PICTURE): CloudFile => cloudFile(name, body, {}, false);
/** 一張很小的圖片。 */
export const PICTURE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

export const googleWindow = (page: Page): Locator => page.getByRole('dialog', { name: 'Google 的視窗' });
export const carryOn = (page: Page): Locator => page.getByRole('button', { name: '繼續', exact: true });

/** 在 Google 的視窗選帳號並同意；without 是沒有勾選的權限。 */
export async function agree(page: Page, email: string, without?: string): Promise<void> {
  await googleWindow(page).getByLabel('帳號').fill(email);
  if (without) await googleWindow(page).getByLabel(without).uncheck();
  await googleWindow(page).getByRole('button', { name: '同意' }).click();
}

/** 打開看備份的那一頁並登入。 */
export async function openCloud(page: Page, site: Site, email = MEI): Promise<void> {
  await page.goto(`${site.url}cloud.html`);
  await page.getByRole('button', { name: '用 Google 登入' }).click();
  await agree(page, email);
  await expect(page.locator('#who')).toHaveText(email);
}

// ---------------------------------------------------------------- 管理後台

export type Tab = '公用資料' | 'App 版本' | '意見回饋' | '管理員' | '操作紀錄' | '系統';
export const tab = (page: Page, name: Tab): Locator => page.getByRole('button', { name, exact: true });

/** 「公用資料」畫好了。 */
export const consoleReady = (page: Page): Locator => page.getByRole('heading', { name: '分組', exact: true });

/** 從首頁登入，再打開後台。 */
export async function enterConsole(page: Page, mff: Mff, email = ADMIN): Promise<void> {
  await page.goto(mff.site.url);
  await signIn(page, email);
  await consoleLink(page).click();
  await expect(consoleReady(page)).toBeVisible();
}

/** 每個分頁打開時向後端要的資料。 */
const LOADS: Record<Tab, string[]> = { 公用資料: ['/overview'], 'App 版本': ['/app-config'], 意見回饋: ['/feedback'], 管理員: ['/admins'], 操作紀錄: ['/audit'], 系統: ['/overview', '/formats'] };

/** 打開後台的一個分頁，等它用新的資料畫好。 */
export async function openTab(page: Page, name: Tab): Promise<void> {
  const loaded = LOADS[name].map((path) => page.waitForResponse((reply) => new URL(reply.url()).pathname === `${APP}/api/admin${path}` && reply.request().method() === 'GET'));
  await tab(page, name).click();
  for (const reply of await Promise.all(loaded)) await reply.finished();
  await settle(page);
  const sign: Record<Tab, Locator> = {
    公用資料: consoleReady(page),
    'App 版本': page.getByLabel('最低可用 App 版本'),
    意見回饋: page.getByRole('heading', { name: '個資刪除請求' }),
    管理員: page.getByRole('button', { name: '新增管理員' }),
    操作紀錄: page.getByText('只能看，不能改或刪'),
    系統: page.getByRole('button', { name: '重新載入快取' }),
  };
  await expect(sign[name]).toBeVisible();
}

/** 做一個會先問一次的動作，按「確定」或「取消」，回傳問了什麼。 */
export async function asked(page: Page, action: () => Promise<void>, choice: '確定' | '取消' = '確定'): Promise<string> {
  const question = page.waitForEvent('dialog', { timeout: 10_000 }).then(async (dialog) => {
    const text = dialog.message();
    await (choice === '確定' ? dialog.accept() : dialog.dismiss());
    return text;
  });
  await action();
  return question;
}

/** 同時包含這幾樣東西的最小一塊。 */
function block(page: Page, ...inside: Locator[]): Locator {
  return inside.reduce((found, has) => found.filter({ has }), page.getByRole('main').locator('div')).last();
}

/** 改一個欄位並離開它（離開時才會存）。 */
export async function edit(field: Locator, text: string): Promise<void> {
  await field.fill(text);
  await field.press('Tab');
}

export type Kind = '分組' | '食材' | '單位';

/** 「公用資料」的一塊：分組、食材或單位。 */
export const section = (page: Page, kind: Kind): Locator => block(page, page.getByRole('heading', { name: kind, exact: true }), page.getByRole('table'));

/** 編號是 id 的那一列。食材只列出選單上選的那個分組的。 */
export function item(page: Page, kind: Kind, id: number): { row: Locator; name: Locator; emoji: Locator; sort: Locator; group: Locator; disabled: Locator; standard: Locator; remove: Locator } {
  const row = section(page, kind).getByRole('row').filter({ hasText: new RegExp(`^\\s*${id}\\s`) });
  return {
    row, name: row.getByLabel('名稱'), emoji: row.getByLabel('圖示'), sort: row.getByLabel('排序'), group: row.getByLabel('分組'),
    disabled: row.getByLabel('停用'), standard: row.getByLabel('預設'), remove: row.getByRole('button', { name: '刪除' }),
  };
}

/** 選要看哪個分組的食材。 */
export const groupChoice = (page: Page): Locator => section(page, '食材').getByLabel('分組：');

/** 畫面上列出的每一列：編號、名稱、圖示、排序、停用，以及食材的分組或單位的預設。 */
export const listed = (page: Page, kind: Kind): Promise<Json[]> => section(page, kind).getByRole('row').filter({ has: page.getByRole('cell') }).evaluateAll((rows) => rows.map((row) => {
  const field = (name: string) => [...row.querySelectorAll<HTMLInputElement>('input, select')].find((f) => f.getAttribute('aria-label') === name || f.labels?.[0]?.textContent?.trim() === name);
  const found: Record<string, unknown> = { id: Number((row as HTMLTableRowElement).cells[0].textContent), name: field('名稱')!.value, sort: Number(field('排序')!.value), disabled: field('停用')!.checked };
  if (field('圖示')) found.emoji = field('圖示')!.value;
  if (field('分組')) found.group_id = Number(field('分組')!.value);
  if (field('預設')) found.default = field('預設')!.checked;
  return found;
}));

/** 「新增」分組、食材或單位的那一排。 */
export function adding(page: Page, kind: Kind): { name: Locator; emoji: Locator; add: Locator } {
  const [label, button] = { 分組: ['分組名稱', '新增分組'], 食材: ['食材名稱', '新增到這個分組'], 單位: ['單位名稱', '新增單位'] }[kind];
  const row = block(page, page.getByLabel(label), page.getByRole('button', { name: button }));
  return { name: row.getByLabel(label), emoji: row.getByLabel('圖示'), add: row.getByRole('button', { name: button }) };
}

/** 新增一個分組、食材或單位，等它存好。 */
export async function addItem(page: Page, kind: Kind, name: string, emoji = '🥕'): Promise<void> {
  const form = adding(page, kind);
  await form.name.fill(name);
  if (kind !== '單位') await form.emoji.fill(emoji);
  await form.add.click();
  await expect(page.getByText(`已新增${kind}`)).toBeVisible();
  await settle(page);
}

/** 兩份公用資料發布狀態的那一行。 */
export function release(page: Page, name: '副食品清單' | '單位'): { line: Locator; publish: Locator } {
  const line = block(page, page.getByText(name, { exact: true }), page.getByRole('button', { name: '發布', exact: true }));
  return { line, publish: line.getByRole('button', { name: '發布', exact: true }) };
}

/** 清單上含有這段文字的那一列（不算標題列）。 */
export const row = (page: Page, text: string): Locator => page.getByRole('row').filter({ has: page.getByRole('cell'), hasText: text });

/** 打開的那一則意見回饋。 */
export const opened = (page: Page): Locator => block(page, page.getByRole('button', { name: '關閉' }), page.getByRole('heading', { name: '快照' }));

export async function openReport(page: Page, text: string): Promise<Locator> {
  const loaded = page.waitForResponse((reply) => /\/api\/admin\/feedback\/[0-9a-f-]{36}$/.test(reply.url()) && reply.request().method() === 'GET');
  await row(page, text).click();
  await (await loaded).finished();
  await settle(page);
  await expect(opened(page)).toBeVisible();
  return opened(page);
}

export async function addAdmin(page: Page, email: string, note = ''): Promise<void> {
  // 意見回饋的分頁也有 Email 與備註，只找現在看得到的。
  await page.getByLabel('Email', { exact: true }).filter({ visible: true }).fill(email);
  await page.getByLabel('備註', { exact: true }).filter({ visible: true }).fill(note);
  await page.getByRole('button', { name: '新增管理員' }).click();
}
