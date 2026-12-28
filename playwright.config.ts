import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests',
  globalSetup: ['./build.ts', './database.ts'],
  timeout: 60_000,
  expect: { timeout: 8000 },
  workers: Number(process.env.WORKERS ?? 4),
  fullyParallel: true,
  // 失敗就是失敗，不重試，也不允許留下只跑一個案例的設定。
  retries: 0,
  forbidOnly: true,
  // 基準圖只能刻意更新，不會自動把現在的畫面當成正確答案。
  updateSnapshots: 'none',
  snapshotPathTemplate: 'baselines/{arg}{ext}',
  reporter: [['list'], ['html', { open: 'never' }], ['json', { outputFile: 'results.json' }]],
  use: {
    // 每個案例都留操作紀錄和最後的畫面。
    trace: 'on',
    screenshot: 'on',
    locale: 'zh-TW',
    timezoneId: 'Asia/Taipei',
    // 除了這台電腦，任何網址都查不到位址：測試連不到正式的後端，也連不到別的網站。
    launchOptions: { args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] },
  },
});
