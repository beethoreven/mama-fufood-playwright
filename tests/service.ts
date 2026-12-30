// 測試的舞台：真的後端、真的網頁檔案，都在這台電腦上，跟正式的那一套沒有關係。
//
//   瀏覽器 ─ Site（網站的靜態檔）
//          ├ Relay（中繼）─ 後端
//          └ Drive（假的 Google 雲端硬碟）
//
// 中繼站在瀏覽器與後端中間：記下每一個請求，也能照案例的需要斷線、不回應，或晚一點才放行。

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';

const REPO = resolve(import.meta.dirname, '..');
export const WEB_DIR = resolve(REPO, process.env.WEB_DIR ?? '../mama-fufood-web');
const BACKEND_DIR = resolve(REPO, process.env.BACKEND_DIR ?? '../router-backend');

export type Seen = { method: string; url: string; headers: http.IncomingHttpHeaders; body: string; status?: number };

/** 照常處理（undefined）、斷線（drop）、收下卻不回應（hang）；假的雲端硬碟還可以直接回一個錯誤代碼。 */
export type Verdict = 'drop' | 'hang' | number | undefined;
export type Rule = (request: Seen) => Verdict | Promise<Verdict>;

function record(req: http.IncomingMessage): Seen {
  const seen: Seen = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: '' };
  // 內容很大的不用全部記著。
  req.on('data', (chunk: Buffer) => { if (seen.body.length < 65536) seen.body += chunk.toString('utf8'); });
  return seen;
}

function listen(server: http.Server): Promise<number> {
  return new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => done((server.address() as { port: number }).port));
  });
}

function close(server: http.Server): Promise<void> {
  return new Promise((done) => { server.close(() => done()); server.closeAllConnections(); });
}

// ---------------------------------------------------------------- 後端

/** 後端的行程。匯入套件要一兩秒，所以同一個 worker 共用一個行程，每個案例開始前清成全新的。 */
export class BackendProcess {
  readonly #child: ChildProcess;
  readonly #replies: AsyncIterator<string>;

  constructor(site: string) {
    // 這台電腦上的環境變數一律不帶進去，只留找得到程式需要的幾個。
    const env = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'LANG'].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])));
    this.#child = spawn(join(BACKEND_DIR, '.venv/bin/python'), [join(REPO, 'service/serve.py'), BACKEND_DIR, site], {
      env: { ...env, PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    this.#replies = createInterface({ input: this.#child.stdout! })[Symbol.asyncIterator]();
  }

  async ask<T = Record<string, never>>(command: Record<string, unknown>): Promise<T> {
    this.#child.stdin!.write(JSON.stringify(command) + '\n');
    const { value, done } = await this.#replies.next();
    if (done) throw new Error('後端的行程結束了，原因在上面的輸出');
    const reply = JSON.parse(value);
    if (reply.error) throw new Error(`後端：${reply.error}`);
    return reply;
  }

  async end(): Promise<void> {
    const ended = new Promise((done) => this.#child.once('exit', done));
    this.#child.stdin!.end();
    await ended;
  }
}

// ---------------------------------------------------------------- 中繼

export class Relay {
  /** 瀏覽器送給後端的每一個請求，照順序。 */
  seen: Seen[] = [];
  /** 後端現在的埠；null 是連不上，連過來就斷線。 */
  target: number | null = null;
  /** 這個請求怎麼辦。可以等到案例說好了才放行。 */
  rule: Rule = () => undefined;
  port = 0;

  readonly #server = http.createServer(async (req, res) => {
    const seen = record(req);
    this.seen.push(seen);
    req.pause();
    const verdict = await this.rule(seen);
    if (verdict === 'hang') return;
    if (verdict === 'drop' || this.target === null) {
      req.socket.destroy();
      return;
    }
    const up = http.request({ host: '127.0.0.1', port: this.target, method: req.method, path: req.url, headers: req.headers, agent: false });
    up.on('response', (reply) => {
      seen.status = reply.statusCode;
      res.writeHead(reply.statusCode!, reply.rawHeaders);
      reply.pipe(res);
      reply.on('error', () => res.destroy());
    });
    up.on('error', () => { if (!res.headersSent) req.socket.destroy(); });
    res.on('close', () => up.destroy());
    req.pipe(up);
  });

  get origin(): string { return `http://127.0.0.1:${this.port}`; }

  async open(): Promise<void> { this.port = await listen(this.#server); }
  close(): Promise<void> { return close(this.#server); }
}

// ---------------------------------------------------------------- 假的 Google 雲端硬碟

/** 雲端硬碟裡的一個檔案。hidden：在只有 App 讀得到的隱藏區。 */
export type CloudFile = { id: string; name: string; hidden: boolean; body: Buffer; props: Record<string, string>; created: string };

/** 假的 Google 雲端硬碟，一個帳號一份。只會回答讀取；收到的每一個請求都記下來。 */
export class Drive {
  seen: Seen[] = [];
  rule: Rule = () => undefined;
  /** 每個帳號放的檔案。 */
  accounts: Record<string, CloudFile[]> = {};
  /** 不再有效的授權。 */
  ended = new Set<string>();
  /** 清單一頁最多幾個檔案（正式的最多 1000）。 */
  page = 1000;
  port = 0;
  readonly #used = new Set<string>();

  readonly #server = http.createServer(async (req, res) => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization', 'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE' };
    if (req.method === 'OPTIONS') { res.writeHead(204, headers).end(); return; }
    const seen = record(req);
    this.seen.push(seen);
    const answer = (status: number, body: unknown) => {
      seen.status = status;
      if (Buffer.isBuffer(body)) res.writeHead(status, { ...headers, 'Content-Type': 'application/octet-stream' }).end(body);
      else res.writeHead(status, { ...headers, 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    };
    const refuse = (status: number, reason: string) => answer(status, { error: { code: status, errors: [{ reason }] } });
    const verdict = await this.rule(seen);
    if (verdict === 'hang') return;
    if (verdict === 'drop') { req.socket.destroy(); return; }
    if (typeof verdict === 'number') { refuse(verdict, 'test'); return; }
    const token = seen.headers.authorization?.replace('Bearer ', '') ?? '';
    const email = /^drive-token:([^:]+):/.exec(token)?.[1];
    this.#used.add(token);
    if (!email || this.ended.has(token)) { refuse(401, 'authError'); return; }
    if (seen.method !== 'GET') { refuse(403, 'only reading is expected'); return; }
    const files = this.accounts[email] ?? [];
    const url = new URL(seen.url, 'http://127.0.0.1');
    const [, id] = /^\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname) ?? [];
    if (id) {
      const file = files.find((f) => f.id === decodeURIComponent(id));
      file && url.searchParams.get('alt') === 'media' ? answer(200, file.body) : refuse(404, 'notFound');
    } else if (url.pathname === '/drive/v3/files') {
      const prefix = /name contains '([^']*)'/.exec(url.searchParams.get('q') ?? '')?.[1] ?? '';
      const found = files.filter((f) => f.hidden === (url.searchParams.get('spaces') === 'appDataFolder') && f.name.startsWith(prefix));
      const from = Number(url.searchParams.get('pageToken') ?? 0);
      answer(200, {
        files: found.slice(from, from + this.page).map((f) => ({ id: f.id, name: f.name, size: String(f.body.length), createdTime: f.created, appProperties: f.props })),
        ...(from + this.page < found.length ? { nextPageToken: String(from + this.page) } : {}),
      });
    } else if (url.pathname === '/drive/v3/about') answer(200, { user: { emailAddress: email, displayName: email.split('@')[0] } });
    else refuse(404, 'notFound');
  });

  /** 到現在為止給出去的授權全部失效，像是滿一小時了。 */
  endTokens(): void { for (const token of this.#used) this.ended.add(token); }

  reset(): void { Object.assign(this, { seen: [], rule: () => undefined, accounts: {}, ended: new Set(), page: 1000 }); this.#used.clear(); }

  get origin(): string { return `http://127.0.0.1:${this.port}`; }
  async open(): Promise<void> { this.port = await listen(this.#server); }
  close(): Promise<void> { return close(this.#server); }
}

// ---------------------------------------------------------------- 網站

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.png': 'image/png',
};
const BASE = '/mama-fufood-web/';
export const FAKE_GOOGLE = '__google.js';
const GOOGLE_DRIVE = 'https://www.googleapis.com/drive/v3/';

/**
 * 假的 Google 登入：畫一個帳號欄和一個按鈕，按下去就把那個帳號的憑證交給網頁。
 * 示範版會自己解開憑證、讀出 Email，所以在那裡給的是跟真的一樣分成三段的憑證。
 */
const FAKE_GOOGLE_SCRIPT = `
window.google = { accounts: { id: {
  initialize(options) { this.options = options; },
  renderButton(container) {
    const email = document.createElement('input');
    email.setAttribute('aria-label', '假的 Google 帳號');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = '使用 Google 帳號登入';
    button.addEventListener('click', () => {
      const real = ['{}', JSON.stringify({ email: email.value }), 'signature'].map((part) => btoa(part)).join('.');
      this.options.callback({ credential: location.pathname.includes('/demo') ? real : 'tok:google-id-' + email.value + ':' + email.value });
    });
    container.append(email, button);
  },
} } };
`;

/**
 * 假的授權視窗，畫在網頁裡：填帳號、勾權限、同意或關掉。知道是誰、又同意過的，跟正式的一樣自己關上。
 * window.google_window：blocked 是瀏覽器擋下視窗，choose 是一定要重新選帳號。
 */
const FAKE_GOOGLE_WINDOW = `
window.google.accounts.oauth2 = {
  hasGrantedAllScopes: (answer, ...wanted) => wanted.every((scope) => answer.scope.split(' ').includes(scope)),
  initTokenClient: (options) => ({ requestAccessToken(asked = {}) {
    const mode = window.google_window;
    const give = (email, scopes) => options.callback({ access_token: 'drive-token:' + email + ':' + Math.random(), expires_in: 3599, scope: scopes.join(' ') });
    if (mode === 'blocked') return void setTimeout(() => options.error_callback({ type: 'popup_failed_to_open' }));
    if (asked.prompt === '' && mode !== 'choose') return void setTimeout(() => give(asked.login_hint, options.scope.split(' ')));
    const box = document.createElement('div');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'Google 的視窗');
    box.innerHTML = '<label>帳號<input></label><button type="button">同意</button><button type="button">關掉視窗</button>';
    const boxes = options.scope.split(' ').map((scope) => {
      const label = document.createElement('label'), check = document.createElement('input');
      Object.assign(check, { type: 'checkbox', checked: true, value: scope });
      label.append(check, scope.split('/').at(-1));
      box.append(label);
      return check;
    });
    const [agree, close] = box.querySelectorAll('button');
    agree.addEventListener('click', () => { box.remove(); give(box.querySelector('input').value, boxes.filter((b) => b.checked).map((b) => b.value)); });
    close.addEventListener('click', () => { box.remove(); options.error_callback({ type: 'popup_closed' }); });
    document.body.append(box);
  } }),
};
`;

function swap(text: string, from: string, to: string): string {
  if (!text.includes(from)) throw new Error(`網站改過了，找不到要換成本機位址的地方：${from}`);
  return text.replaceAll(from, () => to);
}

/** 網站的靜態檔。原本的檔案不動，送出去時才把後端的網址和 Google 登入換成本機的。 */
export class Site {
  /** 網站（正式的是 GitHub Pages）收到的每一個請求。 */
  seen: Seen[] = [];
  /** 換掉幾個檔案的內容，例如一份測試用的條款。 */
  files: Record<string, string> = {};
  /** 換掉 js/config.js 的幾個設定。 */
  config: Record<string, string> = {};
  rule: Rule = () => undefined;
  port = 0;

  constructor(readonly relay: Relay, readonly drive: Drive) {}

  readonly #server = http.createServer(async (req, res) => {
    const seen = record(req);
    this.seen.push(seen);
    const verdict = await this.rule(seen);
    if (verdict === 'hang') return;
    if (verdict === 'drop') { req.socket.destroy(); return; }
    const content = this.#read(this.nameOf(seen.url));
    seen.status = content === null ? 404 : 200;
    if (content === null) res.writeHead(404).end();
    else res.writeHead(200, { 'Content-Type': TYPES[extname(this.nameOf(seen.url))] ?? 'application/octet-stream' }).end(content);
  });

  /** 網址對應的檔案名稱，例如 legal/terms.md；資料夾就是裡面的 index.html；不是這個網站的就是空字串。 */
  nameOf(url: string): string {
    const { pathname } = new URL(url, 'http://127.0.0.1');
    return pathname.startsWith(BASE) ? decodeURIComponent(pathname.slice(BASE.length)).replace(/(^|\/)$/, '$1index.html') : '';
  }

  /** 網站原本的檔案內容；沒有這個檔案就是 null。 */
  original(name: string): Buffer | null {
    const file = resolve(WEB_DIR, name);
    return name && file.startsWith(WEB_DIR + sep) && existsSync(file) && statSync(file).isFile() ? readFileSync(file) : null;
  }

  /**
   * 網站設定的正式後端。頁面的安全設定只換掉一模一樣的這個網址，其他一個字都不動：
   * 設定檔和安全設定寫的不是同一個後端時，測試會跟正式的網站一樣連不上。
   */
  get #backend(): string {
    const found = /apiBase: "([^"]+)"/.exec(this.original('js/config.js')?.toString('utf8') ?? '');
    if (!found) throw new Error('網站改過了，js/config.js 裡找不到 apiBase');
    return new URL(found[1]).origin;
  }

  #read(name: string): Buffer | string | null {
    if (name === FAKE_GOOGLE) return FAKE_GOOGLE_SCRIPT + FAKE_GOOGLE_WINDOW;
    if (name in this.files) return this.files[name];
    const content = this.original(name);
    if (content === null) return null;
    if (name === 'js/config.js') return `${swap(content.toString('utf8'), this.#backend, this.relay.origin)}\nObject.assign(window.MFF_CONFIG, ${JSON.stringify(this.config)});\n`;
    if (name === 'index.html' || name === 'admin.html') return swap(content.toString('utf8'), this.#backend, this.relay.origin);
    if (name === 'cloud.html') return swap(swap(content.toString('utf8'), GOOGLE_DRIVE, `${this.drive.origin}/drive/v3/`), this.#backend, this.relay.origin);
    if (name === 'js/drive.js') return swap(swap(content.toString('utf8'), GOOGLE_DRIVE, `${this.drive.origin}/drive/v3/`), '"https://accounts.google.com/gsi/client"', `"${BASE}${FAKE_GOOGLE}"`);
    if (name === 'js/home.js') return swap(content.toString('utf8'), '"https://accounts.google.com/gsi/client"', `"${BASE}${FAKE_GOOGLE}"`);
    if (name === 'demo-en/home.js') return swap(content.toString('utf8'), '"https://accounts.google.com/gsi/client?hl=en"', `"${BASE}${FAKE_GOOGLE}"`);
    return content;
  }

  get origin(): string { return `http://127.0.0.1:${this.port}`; }
  get url(): string { return `${this.origin}${BASE}`; }

  /** 載入過幾次 Google 登入。 */
  get googleLoads(): number { return this.seen.filter((request) => this.nameOf(request.url) === FAKE_GOOGLE).length; }

  async open(): Promise<void> { this.port = await listen(this.#server); }
  close(): Promise<void> { return close(this.#server); }
}
