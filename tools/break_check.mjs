// 故意弄壞：複製一份網站與後端，一次改壞一個地方，對應的案例必須因此失敗。
// 用法：在這個 repo 執行 node tools/break_check.mjs [第幾項 ...]，不寫就全部做。原本的程式不會被動到。
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import database from '../database.ts';

const root = join(import.meta.dirname, '..', '..');
const tests = join(root, 'mama-fufood-playwright');
const PARTS = { web: { dir: 'mama-fufood-web', links: [] }, backend: { dir: 'router-backend', links: ['.venv'] } };
/** 同時做幾項；每一條線有自己的複本。 */
const LANES = Number(process.env.LANES ?? 4);

const HOME = 'js/home.js', API = 'js/api.js', ADMIN = 'js/admin.js', APP = 'apps/mama_fufood';
/** why 是失敗訊息裡要出現的字，確認是因為這個原因失敗，不是別的地方剛好出錯。 */
const BREAKS = [
  // ── 首頁、文件、登入 ──
  { what: '條款載入失敗時不管現在是哪個頁籤', part: 'web', file: HOME, from: 'return show("<p>載入失敗，請重新整理。</p>");', to: '$("doc").innerHTML = "<p>載入失敗，請重新整理。</p>"; return;', cases: ['WEB-25'], why: /一句話說明/ },
  { what: '重新打開網站時不讀存著的登入狀態', part: 'web', file: HOME, from: 'if (api.token()) showAdmin();', to: '', cases: ['WEB-16', 'WEB-17'], why: /admin@example\.com|管理後台/ },
  { what: '後端說登入狀態無效也不收起入口', part: 'web', file: HOME, from: 'if (e.status !== 401 && e.status !== 403) return;', to: 'return;', cases: ['WEB-18'], why: /使用 Google 帳號登入/ },
  { what: '下載連結的檔名少了版本號', part: 'web', file: HOME, from: '/mama-fufood-${v}.apk`', to: '/mama-fufood.apk`', cases: ['WEB-4'], why: /toHaveAttribute/ },
  { what: '網址的 doc 用物件本來就有的名稱也收', part: 'web', file: HOME, from: 'if (!Object.prototype.hasOwnProperty.call(DOCS, doc)) doc = "";', to: 'if (!DOCS[doc]) doc = "";', cases: ['WEB-3'], why: /constructor/ },
  { what: '舊的 401 清掉現在的登入狀態', part: 'web', file: API, from: 'if (token() === sent) setToken(null);', to: 'setToken(null);', cases: ['WEB-19'], why: /admin@example\.com/ },
  { what: '等後端等到 10 分鐘', part: 'web', file: API, from: 'timeoutMs = 75000', to: 'timeoutMs = 600000', cases: ['WEB-20'], why: /連不上後端/ },
  { what: '#標籤 被當成標題', part: 'web', file: 'js/md.js', from: 'const HEADING = /^(#{1,4})\\s+(.*)$/;', to: 'const HEADING = /^(#{1,4})\\s*(.*)$/;', cases: ['WEB-12'], why: /#標籤|strict mode|toBeVisible/ },
  { what: '首頁准許執行行內程式', part: 'web', file: 'index.html', from: "script-src 'self' https", to: "script-src 'self' 'unsafe-inline' https", cases: ['WEB-23'], why: /inline/ },
  { what: '文件的單獨頁面少了僅供參考的說明', part: 'web', file: 'legal.html', from: '<footer>本 App 僅供記錄與參考，非基於醫學知識做的判斷。寶寶有任何反應，請諮詢醫師。</footer>', to: '<footer></footer>', cases: ['WEB-27'], why: /legal\.html/ },
  { what: '登入失敗就清掉登入狀態', part: 'web', file: HOME, from: '} catch (e) {\n      $("login-note")', to: '} catch (e) {\n      api.setToken(null);\n      $("login-note")', cases: ['WEB-26'], why: /admin@example\.com/ },
  { what: '登入時帶著別的分頁的登入狀態', part: 'web', file: HOME, from: ', { session: null });', to: ');', cases: ['WEB-26'], why: /admin@example\.com/ },
  // ── 後台共通 ──
  { what: '後台的安全設定准的是另一個後端', part: 'web', file: 'admin.html', from: 'connect-src \'self\' https://router-backend-3hl2.', to: 'connect-src \'self\' https://another-backend.', cases: ['ADM-7'], why: /分組|找不到要換成本機位址|toBeVisible/ },
  { what: '慢的舊回應蓋掉新的清單', part: 'web', file: ADMIN, from: 'if (mine !== gen.feedback) return;', to: '', cases: ['ADM-8'], why: /這是問題|這是建議/ },
  { what: '不跳脫別人寫的內容', part: 'web', file: ADMIN, from: '.replace(/[&<>"\']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", \'"\': "&quot;", "\'": "&#39;" })[c]);', to: ';', cases: ['ADM-12'], why: /hr|沒有變成元素|沒有執行|toHaveValue/ },
  { what: '時間照瀏覽器的時區', part: 'web', file: ADMIN, from: 'timeZone: "Asia/Taipei", ', to: '', cases: ['ADM-11'], why: /16:22|04:30/ },
  { what: '刪除草稿前不問', part: 'web', file: ADMIN, from: 'if (!confirm("確定刪除這個還沒發布過的草稿嗎？")) return;', to: '', cases: ['ADM-10'], why: /dialog|沒有送出修改/ },
  { what: '連不上後端就不登出', part: 'web', file: ADMIN, from: 'try { await api.call("POST", "/api/admin/logout", undefined, { timeoutMs: 10000, session }); } catch { /* signed out here all the same */ }', to: 'await api.call("POST", "/api/admin/logout", undefined, { timeoutMs: 10000, session });', cases: ['ADM-5'], why: /你的資料只在你手上/ },
  { what: '等後端答應了才清掉登入狀態', part: 'web', file: ADMIN, from: 'api.setToken(null);\n    $("app").hidden', to: '$("app").hidden', cases: ['ADM-50'], why: /按下去的那一刻/ },
  { what: '登出時等後端等到 75 秒', part: 'web', file: ADMIN, from: 'timeoutMs: 10000, session', to: 'timeoutMs: 75000, session', cases: ['ADM-50'], why: /你的資料只在你手上/ },
  { what: '快取沒更新也不說', part: 'web', file: ADMIN, from: 'message("已儲存" + (r.cache_reloaded ? "" : CACHE_STALE)', to: 'message("已儲存"', cases: ['ADM-14'], why: /已儲存/ },
  { what: '長字串不換行', part: 'web', file: 'css/style.css', from: '.card p { overflow-wrap: anywhere; }', to: '', cases: ['ADM-13'], why: /要左右捲動的地方/ },
  { what: '頁首的長帳號不換行', part: 'web', file: 'css/style.css', from: '#who { overflow-wrap: anywhere; }', to: '', cases: ['ADM-13'], why: /要左右捲動的地方/ },
  { what: '手機寬度還是用表格', part: 'web', file: 'css/style.css', from: '@media (max-width: 880px) {', to: '@media (max-width: 300px) {', cases: ['ADM-13'], why: /每一列排成一塊/ },
  { what: '排成一塊時沒寫欄位的名稱', part: 'web', file: 'css/style.css', from: '.console .cell-label { display: inline;', to: '.console .cell-label { display: none;', cases: ['ADM-13'], why: /「排序」/ },
  // ── 公用資料 ──
  { what: '沒寫發布的時間', part: 'web', file: ADMIN, from: '`${r.version}（${fmtTime(r.published_at)}）`', to: 'r.version', cases: ['ADM-17'], why: /發布的台北時間/ },
  { what: '發布不等剛才的修改', part: 'web', file: ADMIN, from: '(await Promise.allSettled([...saving])).find(', to: '[].find(', cases: ['ADM-47'], why: /後改的|新食材|要刪的|沒有發布/ },
  { what: '修改不排隊', part: 'web', file: ADMIN, from: 'const turn = Promise.allSettled([...saving]).then(save);', to: 'const turn = save();', cases: ['ADM-48'], why: /第二次改/ },
  { what: '新增不算在還沒存好的修改裡', part: 'web', file: ADMIN, from: 'await inTurn(() => api.call("POST", "/api/admin/" + kind, item));', to: 'await api.call("POST", "/api/admin/" + kind, item);', cases: ['ADM-47'], why: /新食材|沒有發布/ },
  { what: '新增可以連按', part: 'web', file: ADMIN, from: 'if (adding) return;', to: '', cases: ['ADM-46'], why: /toHaveLength|只要/ },
  { what: '重畫時不管有沒有人在打字', part: 'web', file: ADMIN, from: 'if (typing && focused.value !== focused.defaultValue) {', to: 'if (false) {', cases: ['ADM-23'], why: /打到一半的不會先存|toBeFocused|toHaveValue/ },
  { what: '離開正在打字的欄位時不重畫', part: 'web', file: ADMIN, from: '() => { redrawWaiting = false; loadData(); }', to: '() => { redrawWaiting = false; }', cases: ['ADM-23'], why: /離開之後換成新的/ },
  { what: '重畫時清掉「新增」的欄位', part: 'web', file: ADMIN, from: 'for (const [id, text] of typed) $(id).value = text;', to: '', cases: ['ADM-23'], why: /新增分組之前/ },
  { what: '重畫時清掉還在存的修改', part: 'web', file: ADMIN, from: 'if (!el) continue;  // a food of another group than the one shown', to: 'continue;', cases: ['ADM-23'], why: /還在存|被拒絕的/ },
  { what: '被拒絕的文字沒有標出來', part: 'web', file: ADMIN, from: 'edit.refused = true;', to: '', cases: ['ADM-23'], why: /標出來/ },
  { what: '斷線沒存成功的文字不再重試', part: 'web', file: ADMIN, from: 'if (el.getAttribute("aria-invalid") === "true") el.onchange();', to: '', cases: ['ADM-23'], why: /waitForResponse/ },
  { what: '選著的分組不在了也不換', part: 'web', file: ADMIN, from: 'if (!groups.some((g) => g.id === foodGroup)) foodGroup', to: 'if (foodGroup === null) foodGroup', cases: ['ADM-52'], why: /選單上選的分組的食材/ },
  { what: '勾選被拒絕後留在畫面上', part: 'web', file: ADMIN, from: 'unsaved.delete(field);\n              renderData();', to: 'unsaved.delete(field);', cases: ['ADM-55'], why: /not\.toBeChecked/ },
  { what: '排序照舊用 parseInt', part: 'web', file: ADMIN, from: '(/^\\d+$/.test(text) && Number(text) <= 100000 ? Number(text) : null)', to: '(parseInt(text, 10) || 0)', cases: ['ADM-43'], why: /排序序號要是|toEqual/ },
  { what: '改了正式版沒有重新產生示範版', part: 'web', file: ADMIN, from: '"已存成草稿"', to: '"已經存成草稿"', cases: ['DEMO-6'], why: /對照表|不是最新/ },
  { what: '示範版跟正式版共用登入狀態', part: 'web', file: 'demo/storage-prefix.js', from: 'var PREFIX = "demo:";', to: 'var PREFIX = "";', cases: ['DEMO-4'], why: /示範版還沒有登入/ },
  { what: '示範版的修改沒有提示', part: 'web', file: 'demo/api.js', from: 'toast(fx.text.readOnly);', to: '', cases: ['DEMO-3'], why: /改名稱/ },
  { what: '發布時把還沒發布的全部標成發布過', part: 'backend', file: `${APP}/datasets.py`, from: 'WHERE id = ANY(%s) AND NOT published",\n                    ([item["id"] for item in content[key]],))', to: 'WHERE NOT published")', cases: ['API-60'], why: /還能刪除/ },
  { what: '改單位不排隊', part: 'backend', file: `${APP}/datasets.py`, from: 'def update_unit(cur, unit_id: int, data: dict) -> None:\n    _publish_lock(cur, "units")\n', to: 'def update_unit(cur, unit_id: int, data: dict) -> None:\n', cases: ['API-61'], why: /剛好一個/ },
  { what: '發布不排隊', part: 'backend', file: `${APP}/datasets.py`, from: '        raise EditError(f"沒有這個資料集：{dataset}")\n    _publish_lock(cur, dataset)\n', to: '        raise EditError(f"沒有這個資料集：{dataset}")\n', cases: ['API-57'], why: /toEqual/ },
  { what: '停用的食材從清單消失', part: 'backend', file: `${APP}/datasets.py`, from: 'for f in _foods(cur)],', to: 'for f in _foods(cur) if not f["disabled"]],', cases: ['API-16', 'ADM-16'], why: /disabled|toEqual|toMatchObject/ },
  { what: '發布副食品清單時連單位一起發布', part: 'backend', file: `${APP}/datasets.py`, from: '"SELECT version, format_version, content, published_at, published_by FROM dataset_releases"', to: '"SELECT version, format_version, CASE dataset WHEN \'units\' THEN (SELECT jsonb_build_object(\'units\', jsonb_agg(jsonb_build_object(\'id\', id, \'name\', name, \'sort\', sort, \'default\', is_default, \'disabled\', disabled) ORDER BY sort, id)) FROM units) ELSE content END, published_at, published_by FROM dataset_releases"', cases: ['ADM-16'], why: /單位還沒發布/ },
  { what: '單位的名稱不限長度', part: 'backend', file: `${APP}/datasets.py`, from: 'UNIT_NAME_MAX = 4', to: 'UNIT_NAME_MAX = 40', cases: ['API-43'], why: /units/ },
  { what: '每次啟動都放入初始資料', part: 'backend', file: `${APP}/db.py`, from: '    cur.execute("SELECT 1 FROM dataset_releases WHERE dataset = %s LIMIT 1", (dataset,))\n    if cur.fetchone():\n        return\n', to: '    cur.execute("DELETE FROM dataset_releases WHERE dataset = %s", (dataset,))\n    cur.execute("DELETE FROM foods; DELETE FROM food_groups; DELETE FROM units" if dataset == "food_list" else "SELECT 1")\n', cases: ['API-63'], why: /toEqual|IntegrityError|UniqueViolation/ },
  // ── App 版本、意見回饋、管理員 ──
  { what: '訊息寫英文的欄位代號', part: 'backend', file: `${APP}/app_config.py`, from: 'f"「{NAMES[key]}」要是', to: 'f"{key} 要是', cases: ['ADM-57'], why: /通知文字/ },
  { what: '沒寫原因也不多問', part: 'web', file: ADMIN, from: 'if (leavesReasonBlank() && !confirm(', to: 'if (false && !confirm(', cases: ['ADM-60'], why: /多問一次/ },
  { what: '清掉原因時不多問', part: 'web', file: ADMIN, from: '(!!c.force_reason.trim() || newerVersion(now.min_app_version, c.min_app_version))', to: 'newerVersion(now.min_app_version, c.min_app_version)', cases: ['ADM-60'], why: /多問一次/ },
  { what: '照字母比版本新舊', part: 'web', file: ADMIN, from: 'newerVersion(now.min_app_version, c.min_app_version))', to: 'now.min_app_version > c.min_app_version)', cases: ['ADM-60'], why: /多問一次/ },
  { what: '版本調低也多問', part: 'web', file: ADMIN, from: 'x[at] > y[at]', to: 'x[at] !== y[at]', cases: ['ADM-60'], why: /儲存時問的/ },
  { what: '沒動過的欄位也送出去', part: 'web', file: ADMIN, from: 'if (now[key] === drawn[key]) continue;', to: '', cases: ['ADM-44', 'ADM-45'], why: /已儲存|各改各的/ },
  { what: '不附上打開時的內容', part: 'web', file: ADMIN, from: 'changes.was[key] = loaded[key];', to: '', cases: ['ADM-44', 'ADM-45'], why: /沒有儲存/ },
  { what: '別人改過也照樣存', part: 'backend', file: 'shared/edits.py', from: 'if key in was and current[key] not in (was[key], value):', to: 'if False:', cases: ['ADM-44', 'ADM-45'], why: /沒有儲存/ },
  { what: '最後一頁空了還停在那裡', part: 'web', file: ADMIN, from: 'if (!data.items.length && data.page > 1) {', to: 'if (false) {', cases: ['ADM-49'], why: /第 1 頁/ },
  { what: '篩選的值沒有資料了還留著', part: 'web', file: ADMIN, from: 'if (gone.length) {', to: 'if (false) {', cases: ['ADM-39'], why: /留下來的/ },
  { what: '清單帶著 Email', part: 'backend', file: `${APP}/feedback.py`, from: '_LIST_COLUMNS = ("id", "received_at",', to: '_LIST_COLUMNS = ("id", "received_at", "email",', cases: ['ADM-26'], why: /@example\.com/ },
  { what: 'Email 照內容裡寫的', part: 'backend', file: `${APP}/routes.py`, from: '    email = claims["email"]\n', to: '    email = body.get("email") or claims["email"]\n', cases: ['API-21'], why: /mei@example\.com/ },
  { what: '過期的意見回饋不刪', part: 'backend', file: `${APP}/feedback.py`, from: 'received_at < now() - make_interval(days => %s)"', to: 'received_at < now() - make_interval(days => %s) AND false"', cases: ['API-30'], why: /91 天前/ },
  { what: '存下 Google 帳號編號', part: 'backend', file: `${APP}/routes.py`, from: 'row["email"] = email\n', to: 'row["email"] = email\n            row["install_id"] = sub\n', cases: ['API-31'], why: /google-id-/ },
  { what: '同時送出時各算各的', part: 'backend', file: `${APP}/routes.py`, from: 'cur.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (f"mama-fufood:feedback:{email}",))', to: 'pass', cases: ['API-56'], why: /201/ },
  { what: '登出後登入狀態還能用', part: 'backend', file: `${APP}/admin_routes.py`, from: '                admin.sessions.delete(cur, token)\n', to: '', cases: ['ADM-4', 'API-35'], why: /401/ },
  { what: '移除管理員卻留著他的登入', part: 'backend', file: `${APP}/admin_routes.py`, from: '        removed = admin.admins.remove(cur, email)\n        admin.sessions.delete_for_email(cur, email)\n        return removed', to: '        return admin.admins.remove(cur, email)', cases: ['ADM-33'], why: /使用 Google 帳號登入/ },
  { what: '作廢之後又記住登入狀態', part: 'backend', file: 'shared/admin_auth.py', from: 'if drops != self._drops:', to: 'if False:', cases: ['API-58'], why: /401/ },
  // ── 每日檢查與轉換 ──
  { what: '照字母比版本', part: 'backend', file: `${APP}/routes.py`, from: 'force = app_version < minimum', to: 'force = body["app_version"] < cfg["min_app_version"]', cases: ['API-15'], why: /10\.0\.0/ },
  { what: '檢查時記下手機的版本', part: 'backend', file: `${APP}/routes.py`, from: '    cfg = snap["app_config"]\n', to: '    cfg = snap["app_config"]\n    with db.connection() as conn:\n        conn.execute("UPDATE app_config SET updated_by = %s", (body["app_version"],))\n', cases: ['API-20'], why: /toEqual/ },
  { what: '支援的格式版本不檢查', part: 'backend', file: `${APP}/routes.py`, from: 'or any(isinstance(f, bool) or not isinstance(f, int) for f in formats)):', to: 'or False):', cases: ['API-19'], why: /formats/ },
  { what: '舊紀錄沒有補上腹瀉或嘔吐', part: 'backend', file: `${APP}/export_formats/__init__.py`, from: 'if key == "reaction":', to: 'if key == "never":', cases: ['API-51'], why: /200/ },
  { what: '轉換時把紀錄寫進後端的紀錄', part: 'backend', file: `${APP}/routes.py`, from: '    return converter.answer(request, claims["sub"])', to: '    log.info("%s", __import__("gzip").decompress(request.get_data()).decode())\n    return converter.answer(request, claims["sub"])', cases: ['API-52'], why: /只有我知道的事/ },
];

const wanted = process.argv.slice(2).map(Number);
const queue = BREAKS.map((b, i) => ({ ...b, number: i + 1 })).filter((b) => !wanted.length || wanted.includes(b.number));
const work = mkdtempSync(join(tmpdir(), 'break-check-'));

/** 照版控的清單複製一份子 repo（包含還沒提交的修改）。 */
function copyOf(part, to) {
  const from = join(root, part.dir);
  for (const name of execFileSync('git', ['-C', from, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' }).split('\0').filter(Boolean)) {
    if (existsSync(join(from, name))) cpSync(join(from, name), join(to, name), { recursive: true });
  }
  for (const d of part.links) if (existsSync(join(from, d))) symlinkSync(join(from, d), join(to, d));
}

function run(cases, dirs, out) {
  return new Promise((done) => {
    spawn('npx', ['playwright', 'test', '-g', cases.map((c) => `@${c}\\b`).join('|'), '--reporter=json', '--workers=1', `--output=${out}-files`], {
      cwd: tests, env: { ...process.env, BUILT: '1', WEB_DIR: dirs.web, BACKEND_DIR: dirs.backend, PLAYWRIGHT_JSON_OUTPUT_NAME: out }, stdio: 'ignore',
    }).on('close', done);
  });
}

const lines = new Map();
let bad = 0;
async function lane(number) {
  const dirs = {};
  for (const [name, part] of Object.entries(PARTS)) copyOf(part, dirs[name] = join(work, `lane${number}`, part.dir));
  // 產生示範版要讀 App 內建的公用資料。
  symlinkSync(join(root, 'mama-fufood-app'), join(work, `lane${number}`, 'mama-fufood-app'));
  for (let b; (b = queue.shift());) {
    const path = join(dirs[b.part], b.file);
    const good = readFileSync(path, 'utf8');
    if (good.split(b.from).length !== 2) { lines.set(b.number, [`❌ ${b.number}. ${b.what}：找不到要改的程式，程式改過了，這一項要更新`]); bad++; continue; }
    writeFileSync(path, good.replace(b.from, () => b.to));
    const out = join(work, `results_${b.number}.json`);
    await run(b.cases, dirs, out);
    writeFileSync(path, good);
    const specs = [];
    (function walk(list) { for (const s of list) { specs.push(...(s.specs ?? [])); walk(s.suites ?? []); } })(JSON.parse(readFileSync(out, 'utf8')).suites);
    lines.set(b.number, b.cases.map((id) => {
      const mine = specs.filter((s) => s.tags.includes(id));
      const errors = mine.flatMap((s) => s.tests.flatMap((t) => t.results.flatMap((r) => r.errors.map((e) => e.message.replaceAll(/\u001b\[[\d;]*m/g, '')))));
      const caught = errors.find((e) => b.why.test(e));
      if (!caught) bad++;
      return `${caught ? '✅' : '❌'} ${b.number}. ${b.what} → ${id} ${caught ? '有抓到' : errors.length ? '失敗了，但不是因為這個原因' : '沒有失敗，案例寫得不夠好'}：${(caught ?? errors[0] ?? '').split('\n').filter((l) => l.trim()).slice(0, 4).join(' ｜ ').slice(0, 200)}`;
    }));
  }
}

const stop = await database();
try {
  await Promise.all(Array.from({ length: Math.min(LANES, queue.length) }, (_, i) => lane(i + 1)));
} finally {
  stop?.();
  rmSync(work, { recursive: true, force: true });
}
for (const [, text] of [...lines].sort(([a], [b]) => a - b)) console.log(text.join('\n'));
process.exitCode = bad ? 1 : 0;
