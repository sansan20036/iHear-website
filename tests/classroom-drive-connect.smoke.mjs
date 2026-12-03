// 2026-11-29 (「老師本人授權」): the owner connects the fixed rooms' recordings to her own Google Drive
// from the fixed rooms page, in a browser, against the built application with disposable local
// storage and the local stand-in of Google's sign-in and Drive (mock-drive-server.mjs on 127.0.0.1;
// it consents at once). The card says nothing is connected; 「連接 Google Drive」 goes to "Google"
// and back through the sign-in route's address; the card then names the account and the folder the
// site made, says only the owner can open it, and 「中斷連接」 forgets the grant. Proves our pages and
// checks, not Google.
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium, expect as playwrightExpect } from '@playwright/test';
import { redactLinks, screenshotSafely, setSession, startAcademyServer, withoutLinkKeys } from './helpers/academy-smoke.mjs';
import { startMockDrive } from '../tools/recording-pathway/drive-test/mock-drive-server.mjs';

const expect = playwrightExpect.configure({ timeout: 15_000 });
const secret = 'classroom-drive-connect-local-acceptance-only';
const owner = 'drive-connect-owner@example.test';
const google = await startMockDrive({ account: 'teacher-drive@example.test' });
Object.assign(process.env, {
  CLASSROOM_PROVIDER: 'synthetic', CLASSROOM_WEBHOOK_SECRET: 'classroom-drive-connect-webhook-local-only',
  CLASSROOM_SYNTHETIC_SECRET: 'classroom-drive-connect-token-local-only', VERCEL_ENV: '', CLASSROOM_MULTI_RECORDING: '',
  CLASSROOM_FIXED_ROOMS: 'on', CLASSROOM_FIXED_ROOM_RECORDING: 'on', CLASSROOM_FIXED_ROOM_CONSENT: '',
  CLASSROOM_DRIVE: 'google', CLASSROOM_DRIVE_GRANT: 'site', CLASSROOM_DRIVE_PARENT_FOLDER_ID: '', CLASSROOM_DRIVE_ROOT_NAME: '',
  AUTH_GOOGLE_ID: 'mock-site-client.apps.googleusercontent.com', AUTH_GOOGLE_SECRET: 'mock-site-not-secret',
  CLASSROOM_GOOGLE_AUTH_ENDPOINT: google.endpoints.authorize, CLASSROOM_GOOGLE_TOKEN_ENDPOINT: google.endpoints.token,
  CLASSROOM_GOOGLE_REVOKE_ENDPOINT: google.endpoints.revoke, CLASSROOM_GOOGLE_API_BASE: google.url,
});
const server = await startAcademyServer({ port: 3271, secret, owners: [owner], name: 'classroom-drive-connect' });
const { origin, directory } = server;
const report = { startedAt: new Date().toISOString(), origin, synthetic: true, googleVerified: false, checks: [], externalRequests: [], pageProblems: [], status: 'running' };
let browser, failure;

async function check(id, name, action) {
  try { await action(); report.checks.push({ id, name, status: 'PASS' }); console.log(`PASS ${id} ${name}`); }
  catch (error) { report.checks.push({ id, name, status: 'FAIL', error: error.message }); throw error; }
}
// The site and the stand-in only: anything else is refused and recorded.
async function context(email) {
  const made = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'zh-TW' });
  made.setDefaultTimeout(15_000);
  await made.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin || url.origin === google.url || url.protocol === 'data:' || url.protocol === 'blob:') return route.continue();
    report.externalRequests.push(url.href);
    return route.abort();
  });
  if (email) await setSession(made, origin, secret, email);
  return made;
}
const shot = (page, name) => screenshotSafely(page, { path: path.join(directory, `${name}.png`), fullPage: true });

try {
  browser = await chromium.launch({ headless: process.env.IHEAR_HEADED !== '1' });
  const page = await (await context(owner)).newPage();
  page.on('console', (message) => { if (message.type() === 'error') report.pageProblems.push(message.text()); });
  page.on('pageerror', (error) => report.pageProblems.push(error.message));
  page.on('dialog', (dialog) => dialog.accept());
  const card = page.locator('[data-drive-card]');

  await check('D1', '還沒有連接：卡片說明錄影先留在 Zoom，並有「連接 Google Drive」按鈕', async () => {
    await page.goto(`${origin}/admin/classrooms/rooms`);
    await expect(card).toHaveAttribute('data-drive-state', 'none');
    await expect(card.locator('[data-drive-none]')).toContainText('還沒有連接。錄影會先留在 Zoom 雲端');
    await expect(card.getByRole('button', { name: '連接 Google Drive' })).toBeEnabled();
    await shot(page, 'd1-not-connected');
  });

  await check('D2', '按「連接 Google Drive」：到 Google（替身）同意後回到固定教室頁，卡片顯示帳號、資料夾、只有老師看得到', async () => {
    await card.getByRole('button', { name: '連接 Google Drive' }).click();
    await page.waitForURL(`${origin}/admin/classrooms/rooms`);
    await expect(card).toHaveAttribute('data-drive-state', 'connected');
    await expect(card.locator('[data-drive-returned]')).toHaveText('已連接 Google Drive。之後的錄影會自動放進下面的資料夾。');
    await expect(card.locator('[data-drive-account]')).toHaveText('已連接的 Google 帳號：teacher-drive@example.test');
    await expect(card.locator('[data-drive-folder]')).toContainText('資料夾：iHear 線上教室錄影');
    await expect(card.getByRole('link', { name: '在 Google 雲端硬碟打開' })).toHaveAttribute('href', /^https:\/\/drive\.google\.com\/drive\/folders\/mock-file-\d+$/);
    await expect(card.locator('[data-drive-check]')).toHaveText('授權有效；資料夾只有您看得到。');
    const folders = [...google.files.values()].filter((file) => file.name === 'iHear 線上教室錄影' && !file.trashed);
    if (folders.length !== 1 || folders[0].parentId !== 'root') throw new Error('the site did not make exactly one folder in My Drive');
    // The sign-in route's address took the return: the stand-in saw one code exchange.
    if (google.log.filter((entry) => entry.path === '/token').length < 2) throw new Error('no code exchange and refresh at the stand-in');
    // 2026-12-03: the space left (the stand-in: 15 GB, nothing filed) as a plain line; no expiry warning yet.
    await expect(card.locator('[data-drive-space]')).toHaveAttribute('data-drive-space', 'ok');
    await expect(card.locator('[data-drive-space]')).toContainText('Google 雲端硬碟還有 15.0 GB 可用');
    await expect(card.locator('[data-drive-expiry]')).toHaveCount(0);
    await shot(page, 'd2-connected');
  });

  // 2026-12-03 (the user: 「不然錄影失敗或是無法上傳到 Google Drive 就不太好了」). The stand-in cannot be
  // made nearly full or near its grant's end on demand, so the card's own answer is rewritten here.
  await check('D2b', 'Drive 卡片提早警告：空間少於 5 GB 黃色、少於 1 GB 紅色；授權剩不到 2 天黃色、到期紅色', async () => {
    const GIB = 1024 ** 3;
    let rewrite = null;
    const checkAnswer = (url) => url.pathname === '/api/admin/classrooms/drive' && url.searchParams.get('check') === '1';
    await page.route(checkAnswer, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      rewrite?.(body.drive);
      await route.fulfill({ response, json: body });
    });
    rewrite = (drive) => { drive.check.space = { limit: 15 * GIB, usage: 12 * GIB }; drive.refreshExpiresAt = new Date(Date.now() + 20.5 * 3_600_000).toISOString(); };
    await page.reload();
    const space = card.locator('[data-drive-space]');
    const expiry = card.locator('[data-drive-expiry]');
    await expect(space).toHaveAttribute('data-drive-space', 'warn');
    await expect(space).toHaveClass(/warning/);
    await expect(space).toContainText('只剩 3.0 GB');
    await expect(expiry).toHaveAttribute('data-drive-expiry', 'warn');
    await expect(expiry).toContainText('再過大約 20 小時就到期');
    await shot(page, 'd2b-warnings');
    rewrite = (drive) => { drive.check.space = { limit: 15 * GIB, usage: 14.5 * GIB }; drive.refreshExpiresAt = new Date(Date.now() - 60_000).toISOString(); };
    await page.reload();
    await expect(space).toHaveAttribute('data-drive-space', 'low');
    await expect(space).not.toHaveClass(/warning/);
    await expect(space).toContainText('快滿了：只剩 0.5 GB');
    await expect(expiry).toHaveAttribute('data-drive-expiry', 'low');
    await expect(expiry).toContainText('請馬上按「重新連接」');
    await shot(page, 'd2b-problems');
    await page.unroute(checkAnswer);
    await page.reload();
    await expect(space).toHaveAttribute('data-drive-space', 'ok');
    await expect(expiry).toHaveCount(0);
  });

  // 2026-12-03 (the user: 「選英文(EN)，還是顯示中文」): the card speaks the admin's language.
  await check('D2c', '後台切到 EN：Drive 卡片整張是英文（標題、帳號、資料夾、檢查結果、空間、按鈕），只有資料夾自己的名字是中文；切到简是簡體；切回繁恢復原文', async () => {
    const language = (name) => page.locator('.admin-languages button', { hasText: name });
    await language('EN').click();
    await expect(card.locator('h2')).toHaveText('Where recordings are kept (Google Drive)');
    await expect(card.locator('[data-drive-account]')).toHaveText('Connected Google account: teacher-drive@example.test');
    await expect(card.locator('[data-drive-folder]')).toContainText('Folder: iHear 線上教室錄影');
    await expect(card.getByRole('link', { name: 'Open in Google Drive' })).toBeVisible();
    await expect(card.locator('[data-drive-check]')).toHaveText('The permission is valid; only you can see the folder.');
    await expect(card.locator('[data-drive-space]')).toContainText('Google Drive has 15.0 GB free');
    for (const name of ['Check again', 'Reconnect', 'Disconnect']) await expect(card.getByRole('button', { name })).toBeVisible();
    expect((await card.innerText()).replaceAll('iHear 線上教室錄影', '')).not.toMatch(/[㐀-鿿]/);
    await shot(page, 'd2c-english');
    await language('简').click();
    await expect(card.locator('h2')).toHaveText('录像存放位置（Google 云端硬盘）');
    await expect(card.getByRole('button', { name: '重新检查' })).toBeVisible();
    await language('繁').click();
    await expect(card.locator('h2')).toHaveText('錄影存放位置（Google 雲端硬碟）');
    await expect(card.getByRole('button', { name: '重新檢查' })).toBeVisible();
  });

  await check('D3', '資料夾被設成「知道連結的任何人」：按「重新檢查」顯示錄影不會放進去', async () => {
    const folder = [...google.files.values()].find((file) => file.name === 'iHear 線上教室錄影');
    folder.sharing = [{ type: 'anyone', role: 'reader' }];
    await card.getByRole('button', { name: '重新檢查' }).click();
    await expect(card.locator('[data-drive-check]')).toHaveAttribute('data-drive-check', 'blocked');
    await expect(card.locator('[data-drive-check]')).toContainText('錄影不會放進去');
    folder.sharing = [];
    await card.getByRole('button', { name: '重新檢查' }).click();
    await expect(card.locator('[data-drive-check]')).toHaveAttribute('data-drive-check', 'private');
  });

  await check('D4', '「中斷連接」：確認後忘記授權，卡片回到還沒有連接', async () => {
    await card.getByRole('button', { name: '中斷連接' }).click();
    await expect(card.locator('[data-drive-returned]')).toHaveText('已經中斷連接。');
    await expect(card).toHaveAttribute('data-drive-state', 'removed');
    await expect(card.getByRole('button', { name: '連接 Google Drive' })).toBeEnabled();
    if (google.log.filter((entry) => entry.path === '/revoke').length !== 1) throw new Error('the grant was not revoked at the stand-in');
    await shot(page, 'd4-disconnected');
  });

  await check('D5', 'Google 那邊按「取消」：回到頁面說明沒有完成授權，什麼都沒保存', async () => {
    // The stand-in always consents; a refusal is Google's return with error=access_denied.
    await page.route(`${google.url}/o/oauth2/v2/auth**`, (route) => {
      const asked = new URL(route.request().url());
      const back = new URL(asked.searchParams.get('redirect_uri'));
      back.searchParams.set('error', 'access_denied');
      back.searchParams.set('state', asked.searchParams.get('state'));
      return route.fulfill({ status: 302, headers: { location: back.toString() } });
    });
    await card.getByRole('button', { name: '連接 Google Drive' }).click();
    await page.waitForURL(`${origin}/admin/classrooms/rooms`);
    await expect(card.locator('[data-drive-returned]')).toContainText('沒有完成授權');
    await expect(card).toHaveAttribute('data-drive-state', 'removed');
  });

  if (report.externalRequests.length) throw new Error(`requests left the site and the stand-in: ${report.externalRequests.join(', ')}`);
  if (report.pageProblems.length) throw new Error(`page problems: ${report.pageProblems.join(' | ')}`);
  report.status = 'PASS';
} catch (error) {
  failure = error;
  report.status = 'FAIL';
} finally {
  report.finishedAt = new Date().toISOString();
  await writeFile(path.join(directory, 'report.json'), `${redactLinks(JSON.stringify(report, null, 2))}\n`);
  await browser?.close();
  server.child.kill();
  await google.close();
  console.log(`${report.status}: ${report.checks.map((entry) => `${entry.id} ${entry.status}`).join(', ')}; requests elsewhere ${report.externalRequests.length}; page problems ${report.pageProblems.length}`);
  console.log(`Report and screenshots: ${directory}`);
}
if (failure) throw withoutLinkKeys(failure);
