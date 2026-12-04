// 2026-11-29 (step 4 of the tutor link and automatic recording): a fixed room that records with a
// notice, end to end in a browser with synthetic data: the built application, disposable local storage
// and test-only sessions; the synthetic provider stands in for Zoom, and this script writes what the
// stand-in's "Zoom" says (who is in the session) into its file. The room's door tells everyone the
// lesson is recorded (no tick box); with two people in Zoom, their pages' status asks let the server
// look at the room and start the recording; only the person who came in with the room's tutor link
// has the start and stop button; the owner's end is the lesson's ordinary end; the owner's card says
// where the recording stands. Proves our pages and checks, not Zoom.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium, expect as playwrightExpect } from '@playwright/test';
import { redactLinks, withoutLinkKeys, screenshotSafely, localContext, startAcademyServer } from './helpers/academy-smoke.mjs';

const expect = playwrightExpect.configure({ timeout: 15_000 });
const secret = 'classroom-rooms-recording-local-acceptance-only';
const owner = 'rooms-recording-owner@example.test';
Object.assign(process.env, {
  CLASSROOM_PROVIDER: 'synthetic', CLASSROOM_DRIVE: 'local', CLASSROOM_WEBHOOK_SECRET: 'classroom-rooms-recording-webhook-local-only',
  CLASSROOM_SYNTHETIC_SECRET: 'classroom-rooms-recording-token-local-only', VERCEL_ENV: '', CLASSROOM_MULTI_RECORDING: '',
  CLASSROOM_FIXED_ROOMS: 'on', CLASSROOM_FIXED_ROOM_RECORDING: 'on', CLASSROOM_FIXED_ROOM_CONSENT: '',
  // As on the site since 11/29: the room's own board, chat and share turn.
  CLASSROOM_ROOM_BOARD: 'on', CLASSROOM_ROOM_CHAT: 'on', CLASSROOM_ROOM_SHARE_TURN: 'on',
});
const server = await startAcademyServer({ port: 3268, secret, owners: [owner], name: 'classroom-rooms-recording' });
const { origin, directory } = server;
const report = { startedAt: new Date().toISOString(), origin, synthetic: true, zoomVerified: false, checks: [], externalRequests: [], pageProblems: [], status: 'running' };
let browser, failure;

async function check(id, name, action) {
  try { await action(); report.checks.push({ id, name, status: 'PASS' }); console.log(`PASS ${id} ${name}`); }
  catch (error) { report.checks.push({ id, name, status: 'FAIL', error: error.message }); throw error; }
}
const context = options => localContext(browser, origin, { external: report.externalRequests, secret, locale: 'zh-TW', ...options });
// After the lesson ends, each page's next ask is refused (403) and it leaves: expected, not a problem.
let lessonOver = false;
// The Drive card (2026-11-29, after this script) asks its API on every load of the owner's page; a site
// without the site's own Drive grant (this one files locally) answers 404 and the card stays hidden, by
// design. Only that one address's 404 is expected, as in the fixed-rooms and bulk smokes.
const expectedDriveCardAnswer = message => /status of 404/.test(message.text())
  && new URL(message.location().url || 'about:blank', origin).pathname === '/api/admin/classrooms/drive';
function watch(page, who) {
  page.on('console', message => {
    if (message.type() !== 'error') return;
    if (lessonOver && /Failed to load resource: the server responded with a status of (403|409|410)/.test(message.text())) return;
    if (expectedDriveCardAnswer(message)) return;
    report.pageProblems.push(`${who}: ${message.text()}`);
  });
  page.on('pageerror', error => report.pageProblems.push(`${who}: ${error.message}`));
  page.on('dialog', dialog => dialog.accept());
  return page;
}
const shot = (page, name) => screenshotSafely(page, { path: path.join(directory, `${name}.png`), fullPage: true });
// The stand-in's "Zoom": its file, read and written whole (the server adds the calls it took).
const syntheticFile = path.join(directory, 'synthetic-zoom.json');
const synthetic = async () => { try { return JSON.parse(await readFile(syntheticFile, 'utf8')); } catch { return { calls: [], snapshots: {} }; } };
const claimsOf = token => JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8'));

try {
  browser = await chromium.launch({ headless: process.env.IHEAR_HEADED !== '1' });
  const admin = watch(await (await context({ email: owner })).newPage(), 'owner');
  const card = () => admin.locator('[data-room="Room R"]');
  let studentLink, tutorLink, lessonId, eve, tina;
  const people = {};

  await check('N1', '老師建立教室、打開這間的錄影開關：卡片沒有學生名單（只要通知，不用每個人同意）', async () => {
    await admin.goto(`${origin}/admin/classrooms/rooms`);
    await admin.locator('[data-room-direct-choice] input[type="checkbox"]').check();
    await admin.getByLabel('教室名稱（例如 Room 1）').fill('Room R');
    await admin.getByRole('button', { name: '建立教室' }).click();
    await expect(admin.locator('[data-room-tutor-link] code')).toContainText('/classroom/r/FR-');
    studentLink = (await admin.locator('[data-room-link] code').innerText()).trim();
    tutorLink = (await admin.locator('[data-room-tutor-link] code').innerText()).trim();
    await admin.getByRole('button', { name: '我已經記下連結' }).click();
    await card().getByRole('button', { name: '開啟這間的錄影開關' }).click();
    await expect(card().locator('[data-room-recording]')).toHaveAttribute('data-room-recording', 'on');
    await expect(card().locator('[data-room-roster]')).toHaveCount(0);
  });

  // Each person: the door, a name, the classroom page; their participant id from their own token
  // (the stand-in's "Zoom" names people by it, as real Zoom does by the token's user key).
  const enter = async (link, name) => {
    const page = watch(await (await context({})).newPage(), `room-r-${name}`);
    await page.goto(link);
    await expect(page.locator('[data-room-recorded]')).toHaveText('本堂課程將自動錄影，並儲存至 iHear 指定的 Google Drive。');
    await expect(page.locator('input[type="checkbox"]')).toHaveCount(0);
    await page.getByLabel(/Your English Name/).fill(name);
    await page.getByRole('button', { name: '進入教室' }).click();
    await expect(page).toHaveURL(new RegExp(`${origin}/classroom/L-[0-9a-f]{32}$`));
    const answer = page.waitForResponse(response => /\/api\/classroom\/L-[0-9a-f]{32}\/join$/.test(new URL(response.url()).pathname) && response.request().method() === 'POST');
    await page.getByRole('button', { name: '進入教室' }).click();
    const claims = claimsOf((await (await answer).json()).session.token);
    people[name] = claims.user_key;
    lessonId = claims.session_key;
    await expect(page.locator('.room2-top .classroom-room-connection')).toHaveText('已連線');
    return page;
  };

  await check('N2', '學生打開連結：進教室頁寫著會自動錄影（沒有勾選框）；進入後標示「未錄影」，沒有開始或停止錄影的按鈕', async () => {
    eve = await enter(studentLink, 'Eve');
    await expect(eve.locator('.classroom-room-badge')).toHaveText('未錄影');
    await expect(eve.locator('[data-room-recording-button]')).toHaveCount(0);
  });

  await check('N3', '用小老師連結進來的人：有「開始錄影」按鈕', async () => {
    tina = await enter(tutorLink, 'Tina');
    const button = tina.locator('[data-room-recording-button]');
    await expect(button).toHaveAttribute('data-room-recording-button', 'off');
    await expect(button).toContainText('開始錄影');
    await shot(tina, 'n3-tutor-link-record-button');
  });

  await check('N4', '模擬的 Zoom 裡有兩個人：頁面定期詢問時，伺服器自動開始錄影（不用任何人按）；大家的標示變成「正在啟動錄影」，小老師的按鈕變成「停止錄影」', async () => {
    const sessionId = `SYN-SESSION-${lessonId}`;
    const since = new Date(Date.now() - 60_000).toISOString();
    const state = await synthetic();
    state.snapshots[lessonId] = {
      lessonId, providerSessionId: sessionId, recordings: [],
      details: { session_name: `ihear-${lessonId.toLowerCase()}`, start_time: since },
      users: Object.values(people).map(key => ({ user_key: key, join_time: since })),
    };
    await writeFile(syntheticFile, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    await expect.poll(async () => (await synthetic()).calls.filter(call => call.type === 'recording.start' && call.lessonId === lessonId).map(call => call.detail), { timeout: 60_000 }).toEqual([sessionId]);
    await expect(eve.locator('.classroom-room-badge')).toHaveText(/正在啟動錄影|錄影中/, { timeout: 30_000 });
    await expect(tina.locator('[data-room-recording-button]')).toHaveAttribute('data-room-recording-button', 'on', { timeout: 30_000 });
    await expect(tina.locator('[data-room-recording-button]')).toContainText('停止錄影');
    await shot(eve, 'n4-recording-started');
  });

  await check('N5', '小老師按「停止錄影」（先確認）：伺服器停止錄影；按鈕回到「開始錄影」，大家的標示是「未錄影」', async () => {
    await tina.locator('[data-room-recording-button]').click();
    await expect.poll(async () => (await synthetic()).calls.filter(call => call.type === 'recording.stop' && call.lessonId === lessonId).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
    await expect(tina.locator('[data-room-recording-button]')).toHaveAttribute('data-room-recording-button', 'off');
    await expect(tina.locator('.classroom-room-badge')).toHaveText('未錄影');
    await expect(eve.locator('.classroom-room-badge')).toHaveText('未錄影', { timeout: 30_000 });
    await shot(tina, 'n5-stopped-by-room-host');
  });

  await check('N6', '老師按「結束這次上課」：大家的頁面說老師已結束；卡片寫著上一次上課的錄影「處理中」（錄過，等 Zoom 處理完）', async () => {
    await admin.reload();
    lessonOver = true;
    await card().getByRole('button', { name: '結束這次上課' }).click();
    await expect(eve.getByText('老師已結束這次上課。下次上課時，請再打開同一個教室連結。')).toBeVisible({ timeout: 45_000 });
    await admin.reload();
    await expect(card().locator('[data-room-recording-state]')).toHaveAttribute('data-room-recording-state', 'PROCESSING');
    await expect(card().locator('[data-room-recording-state]')).toContainText('上一次上課的錄影：處理中');
    await shot(admin, 'n6-card-after-the-lesson');
  });

  await check('N7', '沒有對外請求，頁面沒有非預期的錯誤', async () => {
    if (report.externalRequests.length) throw new Error(`external requests: ${report.externalRequests.join(', ')}`);
    if (report.pageProblems.length) throw new Error(`page problems: ${report.pageProblems.join(' | ')}`);
  });
  report.status = 'passed';
} catch (error) {
  failure = error;
  report.status = 'failed';
  report.error = error.message;
} finally {
  report.finishedAt = new Date().toISOString();
  await writeFile(path.join(directory, 'report.json'), `${redactLinks(JSON.stringify(report, null, 2))}\n`);
  await browser?.close();
  server.child.kill();
  console.log(`Report and screenshots: ${directory}`);
}
if (failure) throw withoutLinkKeys(failure);
