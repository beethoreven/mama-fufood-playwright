# 中文

## mama-fufood-playwright — 媽媽記副食品的端對端測試

用 [Playwright](https://playwright.dev/) 從使用者的角度測媽媽記副食品的網站、管理後台、示範版與後端：在真的瀏覽器裡操作網頁，或直接呼叫後端的 API，再看畫面、回應與資料庫裡真正的內容對不對。手機 App 不在這裡測。

### 組成

| 位置 | 內容 |
|---|---|
| `tests/*.spec.ts` | 案例，一個檔案一組：首頁、條款與說明、登入、連線、後台共通、公用資料、App 版本、意見回饋、管理員、紀錄與系統、API、示範版 |
| `tests/app.ts` | 每個案例一份全新的後端，以及使用者在網站、後台、手機上做得到的動作 |
| `tests/service.ts` | 測試的舞台：後端的行程、網站的靜態檔、瀏覽器與後端中間的中繼站、假的 Google 雲端硬碟 |
| `service/serve.py` | 用後端的原始碼開一份拋棄式的後端，附假的 Google 登入與假的 GitHub |
| `database.ts` | 測試前開一份暫存的 Postgres，測完關掉、刪掉 |
| `build.ts` | 記下測的是哪一版 |
| `test_plan.md` | 測試計畫：規格的每一條用什麼確認、每個案例的步驟和預期結果 |
| `tools/test_report.mjs` | 測完之後執行 `node tools/test_report.mjs`，把每一條規格和結果對在一起，寫成 `test_report.md` |
| `tools/break_check.mjs` | 故意弄壞程式的複本，確認案例抓得到 |

### 測試碰不到真正的資料

- 後端只用測試的設定值，不讀 `.env`；資料庫是這次專用的，每個案例開始前清空，跑完就刪掉。
- 網站是原本的檔案，送出去時才把後端的網址換成本機的。
- Google 登入、Google 雲端硬碟與 GitHub 換成本機的假服務，帳號都是 `@example.com`。假的雲端硬碟只回答讀取，並記下每一個請求。
- 瀏覽器查不到任何網域的位址，只連得到 `127.0.0.1`；案例裡有連到別的網址就算失敗。後端的行程也一樣。

### 兩個人同時做一件事

這種案例由測試決定誰先誰後，不靠時間剛好：中繼站可以先扣住某個請求，資料庫可以先鎖住某張表，後端可以在確認身分的那一步停下來，等另一邊做完才放行。

### 環境需求

- Node.js 26（`.nvmrc` 釘的版本）、macOS。
- 同一層要有 `mama-fufood-web`、`router-backend` 與 `mama-fufood-app`（比對條款文字、檢查示範版用）。`router-backend` 照它的 README 建好 `.venv`，並安裝 PostgreSQL 18（`brew install postgresql@18`）。檢查示範版時會用到 `python3`。
- 暫存的 Postgres 用 5434 埠。這個埠本來就開著的話，會直接用它，在裡面建自己的資料庫。

### 執行

```bash
npm ci
npx playwright install chromium --only-shell
npm test
npm run report
```

- 只跑一組：`npm test -- tests/catalog.spec.ts`；只跑一條：`npm test -- -g "@ADM-54"`。
- `npm run report` 打開結果，每個案例都有操作紀錄與最後的畫面。
- 失敗不會自動重試。

| 環境變數 | 說明 |
|---|---|
| `WORKERS` | 同時跑幾個，預設 4 |
| `WEB_DIR`、`BACKEND_DIR` | 改測別的位置的網站與後端，預設是同一層的那兩個資料夾 |
| `PGBIN` | Postgres 程式的位置，預設問 Homebrew |

---

# English

## mama-fufood-playwright — End-to-end tests for mama-fufood

[Playwright](https://playwright.dev/) tests that use the mama-fufood website, admin console and backend the way a person does: they drive the pages (the demo versions included) in a real browser, or call the API directly, then check the screen, the answers and what is really in the database. The phone app isn't tested here.

- Every test gets an emptied backend with its own local database, in a temporary Postgres that is removed afterwards. The backend only sees test settings (never a `.env`), the site's files are served locally with the backend's address swapped, Google sign-in, Google Drive and GitHub are faked, and both the browser and the backend can only reach `127.0.0.1`.
- Cases about two people acting at once decide the order themselves (a request held back, a table locked, the backend paused at one step), so they never depend on timing.
- Requirements: Node.js 26 and macOS, plus `mama-fufood-web`, `router-backend` (with its `.venv` and PostgreSQL 18) and `mama-fufood-app` next to this folder. The demo check needs `python3`. Port 5434 is used for the database; if something already listens there, that server is used as it is.

```bash
npm ci
npx playwright install chromium --only-shell
npm test
npm run report
```

- Run one group with `npm test -- tests/catalog.spec.ts`, or one case with `npm test -- -g "@ADM-54"`. Failures are never retried.
- `test_plan.md` (in Chinese) lists how each requirement is checked. After a run, `node tools/test_report.mjs` writes `test_report.md`, which matches every requirement with its result; `tools/break_check.mjs` breaks a copy of the code on purpose to confirm the tests notice.
- `WORKERS` sets how many run at once (default 4). `WEB_DIR` and `BACKEND_DIR` point the tests at other copies of the site and the backend; `PGBIN` says where Postgres is when it isn't Homebrew's.
