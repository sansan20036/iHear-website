// The classroom MVP in a browser, end to end with synthetic data: the built application behind
// the checked-in hosting headers, disposable local storage and test-only sessions. The
// synthetic provider stands in for Zoom (this script plays Zoom's signed webhooks) and a local
// folder for Google Drive. Passing proves our pages and logic, not real Zoom behaviour, which
// is accepted separately. No production credentials, data or requests are used.
import { createHmac } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium, expect } from '@playwright/test';
import { redactLinks, withoutLinkKeys, screenshotSafely, localContext, noHorizontalOverflow, startAcademyServer } from './helpers/academy-smoke.mjs';

const secret = 'classroom-local-acceptance-only-not-production';
const webhookSecret = 'classroom-webhook-local-acceptance-only';
const owner = 'classroom-owner@example.test', editor = 'classroom-editor@example.test', tutor = 'classroom-tutor@example.test';
Object.assign(process.env, {
  CLASSROOM_ONE_TO_ONE: 'on', CLASSROOM_PROVIDER: 'synthetic', CLASSROOM_DRIVE: 'local', CLASSROOM_WEBHOOK_SECRET: webhookSecret,
  CLASSROOM_SYNTHETIC_SECRET: 'classroom-token-local-acceptance-only', VERCEL_ENV: '',
});
// The release switch this build was made with (data/classroom-entry.json, on since P3 D2): the
// /classroom checks below take the real server answer for it and replay the other state in the
// browser, so both what a visitor sees now and what they would see after a rollback are checked.
const released = JSON.parse(await readFile('data/classroom-entry.json', 'utf8')).released === true;
const server = await startAcademyServer({ port: 3242, secret, owners: [owner], name: 'classroom' });
const { origin, directory } = server;
const report = { startedAt: new Date().toISOString(), origin, synthetic: true, zoomVerified: false, checks: [], externalRequests: [], status: 'running' };
const consoleProblems = [];
let browser, failure;


// The add-a-lesson form (2026-11-17): the time zone first (US Eastern by default; these lessons are
// Taipei time), the start on a 24-hour clock, then the confirmation the button waits for.
async function fillLesson(page, { code, date, time, tutorCode, studentCode, email }) {
  await page.getByLabel('時區', { exact: true }).selectOption('Asia/Taipei');
  await page.getByLabel('日期', { exact: true }).fill(date);
  await page.getByLabel('開始時間：時').selectOption(time.slice(0, 2));
  await page.getByLabel('開始時間：分').selectOption(time.slice(3, 5));
  await page.getByLabel('時長（分鐘）').fill('60');
  await page.getByLabel('課程代碼').fill(code);
  await page.getByLabel('小老師代碼').fill(tutorCode);
  await page.getByLabel('小老師登入 Email').fill(email);
  await page.getByLabel('學生代碼').fill(studentCode);
  await page.getByRole('checkbox', { name: /我已確認日期、時區和開始時間/ }).check();
  await page.getByRole('button', { name: '新增一對一課程' }).click();
}
async function check(name, action) {
  try { await action(); report.checks.push({ name, status: 'passed' }); console.log(`PASS ${name}`); }
  catch (error) { report.checks.push({ name, status: 'failed', error: error.message }); throw error; }
}
const shot = (page, name) => screenshotSafely(page, { path: path.join(directory, `${name}.png`), fullPage: true, mask: [page.locator('.classroom-link code')] });
// The pages are checked in Traditional Chinese unless a check asks for another language (a CI runner's
// browser defaults to English).
const context = options => localContext(browser, origin, { external: report.externalRequests, secret, locale: 'zh-TW', ...options });
const expectedRefusal = text => /Failed to load resource: the server responded with a status of (401|403)/.test(text);
// This run makes about 30 admin requests in its first minute, about 20 of them the overview's own
// tick. Until R-8 those shared the owner's 30-a-minute admin allowance and one was now and then
// refused (429). The tick now has its own allowance, so nothing in this run may be refused: any
// 429 fails it (the requests that got one are listed).
const limited = [];
function watch(page) {
  page.on('response', item => { if (item.status() === 429) limited.push(new URL(item.url()).pathname); });
  page.on('console', message => { if (message.type() === 'error' && !expectedRefusal(message.text())) consoleProblems.push(message.text()); });
  page.on('pageerror', error => consoleProblems.push(error.message));
  return page;
}
const claimsOf = token => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
// A personal link carries its key behind #, so the browser never sends it to a server.
const keyOf = link => new URLSearchParams(new URL(link).hash.slice(1)).get('k');
// The server rewrites the synthetic provider's file in place, so a read can catch it half
// written; that read counts as "not yet" and the poll reads again.
const calls = async lessonId => {
  const text = await readFile(path.join(directory, 'synthetic-zoom.json'), 'utf8').catch(() => '{"calls":[]}');
  let state;
  try { state = JSON.parse(text); } catch { return null; }
  return state.calls.filter(call => call.lessonId === lessonId).map(call => call.type);
};

// Zoom's side, signed with the test-only secret, with personal data planted that must never show.
async function zoom(type, lesson, object = {}) {
  const body = JSON.stringify({
    event: type, event_ts: Date.now(),
    payload: { account_id: 'synthetic-account', object: { id: 'SYN-SESSION-B', session_id: 'SYN-SESSION-B', session_key: lesson.id, ...object } },
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = `v0=${createHmac('sha256', webhookSecret).update(`v0:${timestamp}:${body}`).digest('hex')}`;
  const response = await fetch(`${origin}/api/recordings/zoom/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-zm-request-timestamp': timestamp, 'x-zm-signature': signature }, body });
  expect(response.status).toBe(200);
}
const zoomUser = (userKey, uuid) => ({ user: { id: '16778240', name: 'Synthetic Display Name', ip_address: '203.0.113.7', user_key: userKey, participant_uuid: uuid, join_time: new Date().toISOString() } });

async function enter(page) {
  const [response] = await Promise.all([
    page.waitForResponse(item => item.url().endsWith('/join') && item.request().method() === 'POST'),
    page.getByRole('button', { name: '進入教室' }).click(),
  ]);
  return { status: response.status(), body: await response.json() };
}

try {
  browser = await chromium.launch({ headless: process.env.IHEAR_HEADED !== '1', slowMo: Number(process.env.IHEAR_E2E_SLOWMO || 0) });
  const start = new Date(Date.now() + 8 * 3600_000 + 5 * 60_000);
  const lesson = { code: 'TEST-B1', date: start.toISOString().slice(0, 10), time: start.toISOString().slice(11, 16), tutorCode: 'TEST-BT1', studentCode: 'TEST-BS1' };
  const ownerContext = await context({ email: owner });
  const admin = watch(await ownerContext.newPage());
  const card = () => admin.locator('.classroom-card', { hasText: lesson.code });
  const refresh = async () => { await admin.reload(); await expect(admin.getByRole('heading', { name: '教室總覽', level: 1 })).toBeVisible(); };

  await check('owners see the classroom overview in synthetic mode; editors are kept out', async () => {
    await admin.goto(`${origin}/admin/classrooms`);
    await expect(admin.getByRole('heading', { name: '教室總覽', level: 1 })).toBeVisible();
    await expect(admin.getByRole('note')).toContainText('合成模式');
    await expect(admin.locator('.admin-sidebar nav button', { hasText: '線上教室' })).toHaveCount(1);
    await expect(admin.locator('.admin-sidebar nav button', { hasText: '總覽' })).toHaveCount(1);
    // 2026-11-29: the fixed rooms' page is one press away, from the menu and from the overview.
    await expect(admin.locator('.admin-sidebar nav button', { hasText: '固定教室' })).toHaveCount(1);
    await expect(admin.locator('[data-rooms-link]')).toHaveAttribute('href', '/admin/classrooms/rooms');
    const added = await admin.evaluate(async email => (await fetch('/api/admin/accounts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) })).status, editor);
    expect(added).toBe(201);
    const editorContext = await context({ email: editor });
    const editorPage = watch(await editorContext.newPage());
    await editorPage.goto(`${origin}/admin/classrooms`);
    await expect(editorPage.getByText('需要擁有者權限。')).toBeVisible();
    await expect(editorPage.locator('.admin-sidebar')).not.toContainText('線上教室');
    await expect(editorPage.locator('.admin-sidebar')).not.toContainText('固定教室');
    const overview = await editorPage.evaluate(async () => (await fetch('/api/admin/classrooms')).status);
    expect(overview).toBe(403);
    await editorContext.close();
  });

  await check('an owner adds a one-to-one lesson; the personal link is shown once', async () => {
    await fillLesson(admin, { ...lesson, email: tutor });
    const link = admin.locator('.classroom-link code');
    await expect(link).toBeVisible();
    lesson.link = await link.textContent();
    lesson.id = new URL(lesson.link).pathname.split('/').pop();
    lesson.key = keyOf(lesson.link);
    expect(lesson.link).toMatch(/\/classroom\/L-[0-9a-f]{32}#k=[A-Za-z0-9_-]{43}$/);
    expect(lesson.id).toMatch(/^L-[0-9a-f]{32}$/);
    await shot(admin, '01-lesson-added');
    await refresh();
    await expect(admin.locator('.classroom-link')).toHaveCount(0);
    expect(await admin.content()).not.toContain(lesson.key);
    await expect(admin.locator('section[aria-label="等待開始"] .classroom-card', { hasText: lesson.code })).toBeVisible();
  });

  await check('synthetic consent for the student and the tutor notice are entered on the overview; each save says which lesson it reached, and a code no lesson has is warned of', async () => {
    // Round 18d (the fourth real-Zoom sitting): a code typed differently from the lesson's (TEST-T4 for
    // TEST-T24) reached no lesson and nobody saw it. The first save here is such a code.
    for (const [code, role] of [[`${lesson.studentCode}X`, 'student'], [lesson.studentCode, 'student'], [lesson.tutorCode, 'tutor']]) {
      await admin.getByPlaceholder('人員代碼').fill(code);
      await admin.getByLabel('角色').selectOption(role);
      const [response] = await Promise.all([
        admin.waitForResponse(item => item.url().endsWith('/api/admin/classrooms/consents')),
        admin.getByRole('button', { name: '儲存' }).click(),
      ]);
      expect(response.status()).toBe(200);
      const notice = admin.locator('.classroom-notice[role="status"]');
      if (code.endsWith('X')) await expect(notice).toContainText(`${code}：已儲存，但昨天到明天之間沒有任何課用這個代碼`);
      else await expect(notice).toHaveText(`${code}：已儲存，套用到這些課： ${lesson.code}`);
    }
  });

  const studentContext = await context({ locale: 'zh-TW', viewport: { width: 390, height: 844 } });
  const student = watch(await studentContext.newPage());
  const tutorContext = await context({ email: tutor, locale: 'zh-TW' });
  const countDeviceRequests = () => {
    window.__deviceRequests = 0;
    if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { window.__deviceRequests += 1; throw new Error('blocked in the test'); };
  };
  await studentContext.addInitScript(countDeviceRequests);
  await tutorContext.addInitScript(countDeviceRequests);
  const tutorPage = watch(await tutorContext.newPage());

  await check('without the personal link or the tutor sign-in nobody gets in', async () => {
    const anonymousContext = await context({ locale: 'zh-TW' });
    const anonymous = watch(await anonymousContext.newPage());
    await anonymous.goto(`${origin}/classroom/${lesson.id}`);
    // The pre-class screen (2026-11-13) asks first: told at once, without a press, and no way in is
    // offered; nothing about the lesson is shown.
    await expect(anonymous.locator('.classroom-room-problem')).toContainText('學生請使用 iHear 提供的個人專屬連結');
    await expect(anonymous.getByRole('link', { name: '小老師登入' })).toBeVisible();
    await expect(anonymous.getByRole('button', { name: '進入教室' })).toHaveCount(0);
    expect(await anonymous.content()).not.toContain(lesson.code);
    // The door itself still refuses, as before.
    const refused = await anonymous.evaluate(async id => {
      const response = await fetch(`/api/classroom/${id}/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      return { status: response.status, body: await response.json() };
    }, lesson.id);
    expect(refused).toMatchObject({ status: 403, body: { code: 'NOT_ON_ROSTER' } });
    expect(refused.body.session).toBeUndefined();
    await anonymousContext.close();
  });

  await check('the student enters with the personal link on a phone, without signing in', async () => {
    await student.goto(lesson.link);
    await expect(student.getByRole('note')).toContainText('測試教室');
    const joined = await enter(student);
    expect(joined).toMatchObject({ status: 200, body: { role: 'student', participantCode: lesson.studentCode } });
    lesson.studentKey = claimsOf(joined.body.session.token).user_key;
    await expect(student.locator('.classroom-room-facts')).toContainText(`學生 ${lesson.studentCode}`);
    await expect(student.getByText('錄影會自動開始和停止')).toHaveCount(0);
    // The student is told about recording too, and the stage says there is no real video.
    await expect(student.locator('.classroom-room-badge')).toHaveText('未錄影');
    await expect(student.locator('.classroom-room-notice')).toContainText('這堂課目前沒有錄影。');
    await expect(student.locator('.classroom-room-connection')).toHaveText('已連線');
    await expect(student.locator('.classroom-room-stage')).toContainText('測試教室沒有真實視訊。');
    expect(await noHorizontalOverflow(student)).toBe(true);
    await shot(student, '02-student-phone');
  });

  await check('the signed-in tutor enters and sees that this lesson may be recorded', async () => {
    await tutorPage.goto(`${origin}/classroom/${lesson.id}`);
    const joined = await enter(tutorPage);
    expect(joined).toMatchObject({ status: 200, body: { role: 'tutor', participantCode: lesson.tutorCode } });
    lesson.tutorKey = claimsOf(joined.body.session.token).user_key;
    lesson.tutorSession = joined.body.session;
    await expect(tutorPage.locator('.classroom-room-recording')).toContainText('未開始');
    // Classroom 2.0: the details are in the "Lesson info" panel, opened from "More"; it stays open.
    await tutorPage.getByRole('button', { name: '更多', exact: true }).click();
    await tutorPage.getByRole('menuitem', { name: '課堂資訊' }).click();
    await expect(tutorPage.getByRole('tab', { name: '課堂資訊' })).toBeFocused();
    await expect(tutorPage.getByText('這堂課可以錄影。')).toBeVisible();
  });

  await check('recording is requested only after the provider confirms the session and both people', async () => {
    expect(await calls(lesson.id)).toEqual([]);
    await zoom('session.started', lesson, { start_time: new Date().toISOString() });
    await zoom('session.user_joined', lesson, zoomUser(lesson.tutorKey, 'UUID-BT1'));
    await zoom('session.user_joined', lesson, zoomUser(lesson.studentKey, 'UUID-BS1'));
    await expect.poll(async () => { await refresh(); return calls(lesson.id); }, { timeout: 20000 }).toEqual(['recording.start']);
    await expect(card()).toContainText('已送出錄影啟動請求');
  });

  await check("only the provider's confirmation turns it into 錄影中, on the overview and both classroom pages", async () => {
    await zoom('session.recording_started', lesson, { recording_file: { recording_start: new Date().toISOString() } });
    await refresh();
    await expect(card()).toContainText('錄影中');
    await expect(card()).toContainText('（視訊服務確認）');
    // Before recording the tutor's page reports every 30 seconds; it learns of the start then.
    await expect(tutorPage.locator('.classroom-room-recording')).toContainText('錄影中', { timeout: 45000 });
    await expect(tutorPage.locator('.classroom-room-recording')).toContainText('已確認');
    await expect(tutorPage.locator('.classroom-room-badge')).toHaveText('錄影中');
    // The student's page reads the same state every 15 seconds.
    await expect(student.locator('.classroom-room-notice')).toContainText('這堂課正在錄影。', { timeout: 30000 });
    await expect(student.locator('.classroom-room-badge')).toHaveText('錄影中');
    await shot(admin, '03-overview-recording');
    await shot(tutorPage, '04-tutor-recording');
    await shot(student, '04-student-recording');
  });

  await check('a withdrawal in class stops recording at once and shows on both pages', async () => {
    await admin.getByPlaceholder('人員代碼').fill(lesson.studentCode);
    await admin.getByLabel('角色').selectOption('student');
    await admin.getByLabel('狀態').selectOption('withdrawn');
    await admin.getByRole('button', { name: '儲存' }).click();
    await expect.poll(async () => { await refresh(); return calls(lesson.id); }, { timeout: 20000 }).toEqual(['recording.start', 'recording.stop']);
    await expect(card()).toContainText('課中撤回錄影同意');
    await expect(tutorPage.getByText('這堂課不錄影。')).toBeVisible({ timeout: 20000 });
    // Until the provider confirms the stop the student is still told it may be recording; after
    // the confirmation, that it is not.
    await zoom('session.recording_stopped', lesson, { recording_file: { recording_end: new Date().toISOString() } });
    await expect(student.locator('.classroom-room-badge')).toHaveText('未錄影', { timeout: 30000 });
    await expect(student.locator('.classroom-room-notice')).toContainText('這堂課目前沒有錄影。');
  });

  await check('the problem is handled on the overview and recorded with who and what', async () => {
    const row = admin.locator('.admin-table tr', { hasText: '課中撤回錄影同意' });
    await expect(row).toContainText('待處置');
    await row.getByPlaceholder('處置說明').fill('TEST: 已和小老師確認錄影停止');
    await row.getByRole('button', { name: '記錄處置' }).click();
    await expect(row).toContainText(`已處置：TEST: 已和小老師確認錄影停止（${owner}`);
    await expect(row).not.toContainText('待處置');
    await shot(admin, '05-overview-handled');
  });

  await check('camera and microphone controls and the simulated video service, with no real device used', async () => {
    const tiles = tutorPage.locator('.classroom-room-stage');
    await expect(tutorPage.locator('.classroom-room-connection')).toHaveText('已連線');
    const mic = tutorPage.getByRole('button', { name: /^麥克風：/ });
    const camera = tutorPage.getByRole('button', { name: /^攝影機：/ });
    await expect(mic).toHaveAttribute('aria-pressed', 'false');
    await mic.click();
    await camera.click();
    await expect(mic).toHaveAttribute('aria-pressed', 'true');
    await expect(camera).toHaveText('攝影機：開');
    await expect(tiles.locator('.self')).toContainText('攝影機開啟（模擬：沒有真實畫面）');
    await expect(tiles.locator('.self')).toContainText('麥克風開啟');
    await tutorPage.getByText('模擬控制（只在測試教室）').click();
    await expect(tiles.locator('.room2-waiting')).toContainText('等待對方進入教室。');
    await expect(tiles.locator('.remote')).toHaveCount(0);
    await tutorPage.getByRole('button', { name: '對方進入', exact: true }).click();
    await expect(tiles.locator('.remote')).toContainText('攝影機開啟（模擬：沒有真實畫面）');
    await tutorPage.getByRole('button', { name: '攝影機被封鎖', exact: true }).click();
    await expect(tutorPage.getByRole('alert').filter({ hasText: '攝影機被封鎖。請在瀏覽器的網站設定允許使用攝影機' })).toBeVisible();
    await expect(camera).toBeDisabled();
    await tutorPage.getByRole('button', { name: '裝置恢復', exact: true }).click();
    await expect(camera).toBeEnabled();
    await expect(camera).toHaveText('攝影機：關');

    // A dropped connection is reported at once and shows on the overview; so does the recovery.
    await tutorPage.getByRole('button', { name: '網路中斷', exact: true }).click();
    await expect(tutorPage.locator('.classroom-room-problem', { hasText: '視訊連線中斷，正在重新連線…' })).toBeVisible();
    await expect(mic).toBeDisabled();
    await expect.poll(async () => { await refresh(); return card().textContent(); }, { timeout: 20000 }).toContain('重新連線中');
    await shot(tutorPage, '07-tutor-reconnecting');
    await tutorPage.getByRole('button', { name: '網路恢復', exact: true }).click();
    await expect(tutorPage.locator('.classroom-room-connection')).toHaveText('已連線');
    await expect.poll(async () => { await refresh(); return card().textContent(); }, { timeout: 20000 }).not.toContain('重新連線中');

    for (const page of [tutorPage, student]) expect(await page.evaluate(() => window.__deviceRequests)).toBe(0);
  });

  // 2026-11-12: chat and raised hands, with the controls drawn as icons. Each synthetic page stands
  // alone (nothing travels between pages), so the other person's line and hand are played by the
  // simulation buttons. Nothing is saved.
  const openSimulation = async page => {
    const panel = page.locator('details.classroom-room-simulator');
    if (!(await panel.evaluate(element => element.open))) await panel.locator('summary').click();
  };
  await check('chat and raised hands: icon controls keep their words, nothing is saved, the other person is played by the simulation', async () => {
    // The student, on a phone.
    const chatButton = student.getByRole('button', { name: /^聊天/ });
    await expect(chatButton).toHaveAttribute('aria-expanded', 'false');
    await chatButton.click();
    const log = student.getByRole('log', { name: '聊天' });
    await expect(student.getByText('聊天內容不會保存，離開教室後就會消失。')).toBeVisible();
    await expect(log).toContainText('還沒有訊息。');
    await student.getByLabel('訊息').fill('TEST: 老師好');
    await student.getByRole('button', { name: '送出', exact: true }).click();
    await expect(log.locator('li.from-self')).toContainText('你');
    await expect(log.locator('li.from-self')).toContainText('TEST: 老師好');
    await expect(student.getByLabel('訊息')).toHaveValue('');
    // A line while the chat is closed: the button counts it, in words for screen readers too.
    await student.getByRole('button', { name: '關閉聊天', exact: true }).click();
    await openSimulation(student);
    await student.getByRole('button', { name: '對方傳來一則訊息', exact: true }).click();
    await expect(chatButton).toHaveAccessibleName('聊天（1 則新訊息）');
    await expect(student.locator('.classroom-room-unread')).toHaveText('1');
    await chatButton.click();
    await expect(log.locator('li.from-tutor')).toContainText('小老師');
    await expect(chatButton).toHaveAccessibleName('聊天');
    // Raising and lowering the hand.
    await student.getByRole('button', { name: '舉手', exact: true }).click();
    await expect(student.getByRole('button', { name: '放下手', exact: true })).toHaveAttribute('aria-pressed', 'true');
    expect(await noHorizontalOverflow(student)).toBe(true);
    await shot(student, '07b-student-chat-hand');
    await student.getByRole('button', { name: '放下手', exact: true }).click();
    await expect(student.getByRole('button', { name: '舉手', exact: true })).toHaveAttribute('aria-pressed', 'false');
    // The microphone and camera are icons now, and still read and say "麥克風：關".
    await expect(student.getByRole('button', { name: /^麥克風：(開|關)$/ })).toHaveText(/^麥克風：(開|關)$/);

    // The tutor has no hand to raise; a student's raised hand shows plainly and is lowered.
    await expect(tutorPage.getByRole('button', { name: '舉手', exact: true })).toHaveCount(0);
    await openSimulation(tutorPage);
    await tutorPage.getByRole('button', { name: '學生舉手', exact: true }).click();
    // Classroom 2.0: told on top of the stage for a few seconds (with the button to lower it), then
    // kept by the top bar, the participants button and the list until the hand is lowered.
    const notice = tutorPage.locator('.room2-notice');
    await expect(notice).toContainText('學生 舉手了');
    await expect(notice.getByRole('button', { name: '放下學生的手', exact: true })).toBeVisible();
    await shot(tutorPage, '07c-tutor-raised-hand');
    await expect(notice).toHaveCount(0, { timeout: 8000 });
    const chip = tutorPage.locator('[data-hands-chip]');
    await expect(chip).toContainText('1 位舉手');
    await expect(tutorPage.getByRole('button', { name: /^參與者（\d+ 位，1 位舉手）$/ })).toBeVisible();
    await chip.click();
    const raised = tutorPage.locator('.classroom-room-hands');
    await expect(raised).toContainText('舉手：學生');
    await raised.getByRole('button', { name: '放下學生的手', exact: true }).click();
    await expect(raised).toHaveCount(0);
    await expect(chip).toHaveCount(0);
  });

  // 2026-11-19 (real Zoom: after 4 of 9 network cuts the room said "connection failed" and waited
  // for a press): the room now asks to join again by itself a few seconds later.
  await check('RC-4b: after a failed connection the room connects again by itself within a few seconds, with one new join request and nobody pressing', async () => {
    const asked = [];
    const listen = item => { if (item.method() === 'POST' && item.url().endsWith(`/api/classroom/${lesson.id}/join`)) asked.push(item); };
    tutorPage.on('request', listen);
    try {
      await tutorPage.getByRole('button', { name: '連線失敗', exact: true }).click();
      await expect(tutorPage.getByRole('alert').filter({ hasText: '視訊無法連線' })).toBeVisible();
      await expect(tutorPage.locator('.classroom-room-connection')).toHaveText('已連線', { timeout: 10_000 });
      expect(asked.length).toBe(1);
    } finally { tutorPage.off('request', listen); }
  });

  // R-1 and R-2 (2026-11-06): "Connect again" used to rejoin with the token given on entry (Zoom's
  // lasts 30 minutes). It now asks the protected join check for a new one each time.
  await check('RC-5: after a failed connection, "Connect again" asks the join check again (once, even on a double click) and reconnects', async () => {
    const joinRequests = [];
    tutorPage.on('request', item => { if (item.method() === 'POST' && item.url().endsWith(`/api/classroom/${lesson.id}/join`)) joinRequests.push(item); });
    lesson.joinRequests = joinRequests;
    const failed = tutorPage.getByRole('alert').filter({ hasText: '視訊無法連線' });
    await tutorPage.getByRole('button', { name: '連線失敗', exact: true }).click();
    await expect(failed).toBeVisible();
    await tutorPage.getByRole('button', { name: '重新連線', exact: true }).dblclick();
    await expect(tutorPage.locator('.classroom-room-connection')).toHaveText('已連線');
    expect(joinRequests.length).toBe(1);
    const fresh = await (await joinRequests[0].response()).json();
    expect(fresh).toMatchObject({ ok: true, role: 'tutor', participantCode: lesson.tutorCode });
    // A new token from the server, issued now: never the one from entry.
    expect(fresh.session.token).not.toBe(lesson.tutorSession.token);
    expect(Date.parse(fresh.session.expiresAt)).toBeGreaterThan(Date.parse(lesson.tutorSession.expiresAt));
    expect(claimsOf(fresh.session.token).user_key).toBe(lesson.tutorKey);
  });

  await check('RC-6: the room joins only with the new answer\'s token; without one it stays failed, and a refusal shows its reason', async () => {
    const failed = tutorPage.getByRole('alert').filter({ hasText: '視訊無法連線' });
    const pill = tutorPage.locator('.classroom-room-connection');
    const again = tutorPage.getByRole('button', { name: '重新連線', exact: true });
    await tutorPage.getByRole('button', { name: '連線失敗', exact: true }).click();
    await expect(failed).toBeVisible();
    // The server's real answer with its token taken out: falling back on an older token would connect.
    await tutorPage.route('**/join', async route => {
      const response = await route.fetch();
      const body = await response.json();
      await route.fulfill({ response, json: { ...body, session: { ...body.session, token: '' } } });
    }, { times: 1 });
    await again.click();
    await expect(failed).toContainText('暫時連不上教室，請稍後再試。');
    await tutorPage.waitForTimeout(1500);
    await expect(pill).not.toHaveText('已連線');
    // The join check refusing (here: the lesson's time window has closed) is shown, and nothing connects.
    await tutorPage.route('**/join', route => route.fulfill({ status: 403, json: { error: 'You cannot enter this classroom', code: 'OUTSIDE_JOIN_WINDOW' } }), { times: 1 });
    await again.click();
    await expect(failed).toContainText('教室在上課前 15 分鐘開放，下課後 15 分鐘關閉。');
    await expect(pill).not.toHaveText('已連線');
    await again.click();
    await expect(pill).toHaveText('已連線');
    await expect(failed).toHaveCount(0);
    expect(lesson.joinRequests.length).toBe(4);
    await shot(tutorPage, '08-tutor-controls');
  });

  await check('the tutor leaves; phone-sized pages never scroll sideways', async () => {
    await tutorPage.getByRole('button', { name: '離開教室' }).click();
    await expect(tutorPage.getByText('你已離開教室。')).toBeVisible();
    await admin.setViewportSize({ width: 390, height: 844 });
    await refresh();
    expect(await noHorizontalOverflow(admin)).toBe(true);
    await shot(admin, '06-overview-phone');
  });

  // Phase 2 (2026-11-06): the page takes the key out of the address bar at once; owners revoke,
  // reissue and cancel, and a link that no longer counts gets no session token.
  const linkLesson = { code: 'TEST-B2', tutorCode: 'TEST-BT2', studentCode: 'TEST-BS2' };
  const linkRow = () => admin.locator('.classroom-lessons tr', { hasText: linkLesson.code });
  const ownerAction = async name => {
    admin.once('dialog', dialog => dialog.accept());
    await linkRow().getByRole('button', { name, exact: true }).click();
  };
  const enterAgain = async page => {
    const [response] = await Promise.all([
      page.waitForResponse(item => item.url().endsWith('/join') && item.request().method() === 'POST'),
      page.getByRole('button', { name: /^(進入教室|重新進入|再試一次)$/ }).click(),
    ]);
    return { status: response.status(), body: await response.json() };
  };
  let kid;

  await check('a personal link is given behind #; the page reads the key and takes it out of the address bar (the older ?k= form too)', async () => {
    await admin.setViewportSize({ width: 1280, height: 900 });
    await refresh();
    await fillLesson(admin, { ...linkLesson, date: lesson.date, time: lesson.time, email: tutor });
    const box = admin.locator('.classroom-link code');
    await expect(box).toBeVisible();
    linkLesson.link = await box.textContent();
    expect(linkLesson.link).toMatch(/\/classroom\/L-[0-9a-f]{32}#k=[A-Za-z0-9_-]{43}$/);
    linkLesson.id = new URL(linkLesson.link).pathname.split('/').pop();
    linkLesson.key = keyOf(linkLesson.link);
    const roomAddress = `${origin}/classroom/${linkLesson.id}`;

    const kidContext = await context({ locale: 'zh-TW' });
    kid = watch(await kidContext.newPage());
    const pageRequests = [];
    kid.on('request', item => pageRequests.push(item.url()));
    await kid.goto(linkLesson.link);
    await expect.poll(() => kid.evaluate(() => window.location.href)).toBe(roomAddress);
    const entered = await enterAgain(kid);
    expect(entered).toMatchObject({ status: 200, body: { role: 'student', participantCode: linkLesson.studentCode } });
    // The key was never in a request address, and is not in the page or its storage.
    expect(pageRequests.filter(url => url.includes(linkLesson.key))).toEqual([]);
    expect(await kid.content()).not.toContain(linkLesson.key);
    expect(await kid.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }))).not.toContain(linkLesson.key);

    const legacyContext = await context({ locale: 'zh-TW' });
    const legacy = watch(await legacyContext.newPage());
    await legacy.goto(`${roomAddress}?k=${linkLesson.key}`);
    await expect.poll(() => legacy.evaluate(() => window.location.href)).toBe(roomAddress);
    expect((await enterAgain(legacy)).status).toBe(200);
    await legacyContext.close();
  });

  await check('revoking the link: "Connect again" gets no new token, and neither does entering again', async () => {
    // These three checks are about the join check. Since 8c27ffd the page also leaves the room by
    // itself when its status check (every 15 seconds) is refused, which would race the clicks
    // below, so the status answers are held back here (a 403 without a code, which never makes the
    // page leave); leaving is tested in classroom-auth.smoke.mjs.
    await kid.route('**/status', route => route.fulfill({ status: 403, json: { error: 'held back by this test' } }));
    await ownerAction('撤銷學生連結');
    await expect(admin.locator('.classroom-notice')).toContainText('學生連結已撤銷');
    await kid.getByText('模擬控制（只在測試教室）').click();
    await kid.getByRole('button', { name: '連線失敗', exact: true }).click();
    const failed = kid.getByRole('alert').filter({ hasText: '視訊無法連線' });
    await expect(failed).toBeVisible();
    const [refusedRejoin] = await Promise.all([
      kid.waitForResponse(item => item.url().endsWith('/join') && item.request().method() === 'POST'),
      kid.getByRole('button', { name: '重新連線', exact: true }).click(),
    ]);
    expect(refusedRejoin.status()).toBe(403);
    expect((await refusedRejoin.json()).session).toBeUndefined();
    await expect(failed).toContainText('這個連結無法進入這堂課。請向 iHear 索取新的連結。');
    await expect(kid.locator('.classroom-room-connection')).not.toHaveText('已連線');
    await kid.getByRole('button', { name: '離開教室' }).click();
    const again = await enterAgain(kid);
    expect(again).toMatchObject({ status: 403, body: { code: 'NOT_ON_ROSTER' } });
    expect(again.body.session).toBeUndefined();
    await expect(kid.locator('.classroom-room-problem')).toContainText('這個連結無法進入這堂課');
  });

  await check('reissuing: the new link is shown once; the old link stays refused and the new one enters', async () => {
    await ownerAction('重發學生連結');
    const box = admin.locator('.classroom-link code');
    await expect(box).toContainText(`/classroom/${linkLesson.id}#k=`);
    linkLesson.newLink = await box.textContent();
    linkLesson.newKey = keyOf(linkLesson.newLink);
    expect(linkLesson.newKey).not.toBe(linkLesson.key);
    await refresh();
    await expect(admin.locator('.classroom-link')).toHaveCount(0);
    expect(await admin.content()).not.toContain(linkLesson.newKey);
    const oldContext = await context({ locale: 'zh-TW' });
    const old = watch(await oldContext.newPage());
    await old.goto(linkLesson.link);
    // The pre-class screen says the old link no longer opens the lesson and offers no way in; the
    // door refuses the old key too.
    await expect(old.locator('.classroom-room-problem')).toContainText('這個連結無法進入這堂課');
    await expect(old.getByRole('button', { name: '進入教室' })).toHaveCount(0);
    expect(await old.evaluate(async ({ id, key }) => {
      const response = await fetch(`/api/classroom/${id}/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key }) });
      return { status: response.status, body: await response.json() };
    }, { id: linkLesson.id, key: linkLesson.key })).toMatchObject({ status: 403, body: { code: 'NOT_ON_ROSTER' } });
    await oldContext.close();
    // Opened in the tab that still shows the room: only the part after # changes, so the page is
    // not reloaded; it must still take the new key (and out of the address bar).
    await kid.goto(linkLesson.newLink);
    await expect.poll(() => kid.evaluate(() => window.location.href)).toBe(`${origin}/classroom/${linkLesson.id}`);
    expect(await enterAgain(kid)).toMatchObject({ status: 200, body: { role: 'student', participantCode: linkLesson.studentCode } });
  });

  await check('cancelling the lesson: the current link gets no token either', async () => {
    await ownerAction('取消課程');
    await expect(linkRow()).toContainText('已取消');
    await expect(linkRow().getByRole('button', { name: '重發學生連結', exact: true })).toBeDisabled();
    await kid.getByRole('button', { name: '離開教室' }).click();
    const refused = await enterAgain(kid);
    expect(refused).toMatchObject({ status: 403, body: { code: 'LESSON_CANCELLED' } });
    expect(refused.body.session).toBeUndefined();
    await expect(kid.locator('.classroom-room-problem')).toContainText('這堂課已經取消。');
    await kid.unroute('**/status');
    await shot(admin, '09-overview-link-actions');
  });

  // /classroom (2026-11-06; D2 2026-11-07): the entry page the home page links to once it opens.
  // While it is not open (the switch off, as after a rollback) only staff the server confirms see
  // more than "not open yet"; an address parameter changes nothing.
  await check('/classroom while it is not open (the real answer, or replayed in this browser once the switch is on): a visitor sees only "not open yet" and a staff sign-in, whatever the address says', async () => {
    const visitorContext = await context({ locale: 'zh-TW', viewport: { width: 390, height: 844 } });
    const visitor = watch(await visitorContext.newPage());
    // The server's own answer to a visitor, asked outside the browser.
    expect(await (await fetch(`${origin}/api/classroom/entry`)).json()).toEqual({ released, preview: false, signedIn: false });
    if (released) await visitor.route('**/api/classroom/entry', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ released: false, preview: false, signedIn: false }) }));
    for (const address of ['/classroom', '/classroom?classroom-preview=1']) {
      await visitor.goto(`${origin}${address}`);
      await expect(visitor.getByText('線上教室尚未開放。')).toBeVisible();
      await expect(visitor.getByRole('link', { name: '工作人員登入' })).toHaveAttribute('href', '/api/auth/signin?callbackUrl=%2Fclassroom');
      await expect(visitor.getByRole('link', { name: '小老師：使用 Google 登入' })).toHaveCount(0);
      await expect(visitor.getByLabel('貼上個人課程連結')).toHaveCount(0);
    }
    expect(await visitor.evaluate(async () => (await fetch('/api/classroom/entry')).json())).toEqual({ released: false, preview: false, signedIn: false });
    const html = await visitor.content();
    for (const value of [lesson.code, lesson.id, linkLesson.code, linkLesson.id]) expect(html).not.toContain(value);
    expect(await noHorizontalOverflow(visitor)).toBe(true);
    await shot(visitor, '10-classroom-entry-not-open');
    await visitorContext.close();
  });

  await check("/classroom once open (the real answer, or replayed in this browser while the switch is off): no tutor sign-in (2026-12-01), and a pasted link opens only this site's room", async () => {
    const visitorContext = await context({ locale: 'zh-TW', viewport: { width: 390, height: 844 } });
    const visitor = watch(await visitorContext.newPage());
    if (!released) await visitor.route('**/api/classroom/entry', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ released: true, preview: false, signedIn: false }) }));
    const requests = [];
    visitor.on('request', item => requests.push(item.url()));
    await visitor.goto(`${origin}/classroom`);
    await expect(visitor.getByText('請使用 iHear 寄給你的個人課程連結進入教室')).toBeVisible();
    await expect(visitor.getByRole('link', { name: '小老師：使用 Google 登入' })).toHaveCount(0);
    await expect(visitor.locator('a[href^="/api/auth/signin"]')).toHaveCount(0);
    const box = visitor.getByLabel('貼上個人課程連結');
    const go = visitor.getByRole('button', { name: '前往教室' });
    // Another site's address, even with a real key in it, is refused, cleared and never opened.
    await box.fill(`https://evil.example/classroom/${lesson.id}#k=${lesson.key}`);
    await go.click();
    await expect(visitor.locator('.classroom-paste').getByRole('alert')).toContainText('這不是有效的 iHear 個人課程連結');
    await expect(box).toHaveValue('');
    expect(visitor.url()).toBe(`${origin}/classroom`);
    // 2026-12-02: a fixed room's link (/classroom/r/FR-…#k=…) goes to that room's door, its key never in a
    // request address. This check's site has no fixed rooms, so the door is stood in for.
    const room = `FR-${'0123456789abcdef'.repeat(2)}`, roomKey = 'r'.repeat(43);
    await visitor.route(`${origin}/classroom/r/**`, route => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>door</title>' }));
    await box.fill(`${origin}/classroom/r/${room}#k=${roomKey}`);
    await go.click();
    await expect.poll(() => visitor.evaluate(() => window.location.pathname + window.location.hash)).toBe(`/classroom/r/${room}#k=${roomKey}`);
    expect(requests.filter(url => url.includes(roomKey))).toEqual([]);
    await visitor.unroute(`${origin}/classroom/r/**`);
    await visitor.goto(`${origin}/classroom`);
    // The real link opens this lesson's room, and the key leaves the address bar at once.
    await box.fill(lesson.link);
    await go.click();
    await expect.poll(() => visitor.evaluate(() => window.location.href)).toBe(`${origin}/classroom/${lesson.id}`);
    expect(await enterAgain(visitor)).toMatchObject({ status: 200, body: { role: 'student', participantCode: lesson.studentCode } });
    expect(requests.filter(url => url.includes(lesson.key))).toEqual([]);
    expect(requests.filter(url => !url.startsWith(origin))).toEqual([]);
    await visitor.getByRole('button', { name: '離開教室' }).click();
    await shot(visitor, '10b-classroom-entry-open-paste');
    await visitorContext.close();
  });

  await check('/classroom for the signed-in tutor (a preview the server confirms while it is not open): only their lessons; an open one is entered from 我的課程, a cancelled one cannot be', async () => {
    const mine = watch(await tutorContext.newPage());
    await mine.goto(`${origin}/classroom`);
    expect(await mine.evaluate(async () => (await fetch('/api/classroom/entry')).json())).toEqual(released ? { released: true, preview: false, signedIn: true } : { released: false, preview: true, signedIn: true });
    const open = mine.locator('.classroom-mine li', { hasText: lesson.code });
    const cancelled = mine.locator('.classroom-mine li', { hasText: linkLesson.code });
    await expect(open).toContainText('可以進入');
    await expect(mine.getByText('工作人員預覽', { exact: false })).toHaveCount(released ? 0 : 1);
    await expect(cancelled).toContainText('已取消');
    await expect(cancelled.getByRole('link')).toHaveCount(0);
    const answer = await mine.evaluate(async () => JSON.stringify(await (await fetch('/api/classroom/my-lessons')).json()));
    for (const value of [lesson.key, linkLesson.key, linkLesson.newKey, tutor, 'token', 'sessionName']) expect(answer).not.toContain(value);
    await shot(mine, '11-classroom-my-lessons');
    // The list leads to the pre-class screen (2026-11-13), where the classroom is entered.
    await open.getByRole('link', { name: '準備上課' }).click();
    await expect(mine).toHaveURL(`${origin}/classroom/${lesson.id}`);
    await expect(mine.getByRole('button', { name: '進入教室' })).toBeVisible();
    await mine.close();
  });

  await check('/classroom for an owner who teaches nothing here: no lessons, the way to the overview (and the preview while it is not open)', async () => {
    const page = watch(await ownerContext.newPage());
    await page.goto(`${origin}/classroom`);
    await expect(page.getByText('目前沒有你的課程。')).toBeVisible();
    await expect(page.getByText('工作人員預覽', { exact: false })).toHaveCount(released ? 0 : 1);
    await expect(page.getByRole('link', { name: '管理全部課程' })).toHaveAttribute('href', '/admin/classrooms');
    await page.close();
  });

  await check('/classroom and the room in Simplified Chinese for a browser set to it, and back to Traditional with one press', async () => {
    const hansContext = await context({ email: tutor, locale: 'zh-CN' });
    const page = watch(await hansContext.newPage());
    await page.goto(`${origin}/classroom`);
    await expect(page.getByRole('heading', { name: '我的课程' })).toBeVisible();
    await expect(page.getByText('工作人员预览', { exact: false })).toHaveCount(released ? 0 : 1);
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-Hans');
    await page.goto(`${origin}/classroom/${lesson.id}`);
    await expect(page.getByRole('button', { name: '进入教室' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-Hans');
    await page.getByRole('button', { name: '繁體中文' }).click();
    await expect(page.getByRole('button', { name: '進入教室' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-Hant');
    await shot(page, '12-classroom-room-languages');
    await hansContext.close();
  });

  // Adding a lesson (2026-11-19). On production an add with "ihear" was refused: a cancelled lesson
  // already had that code. The page said nothing near the button (its message was at the top, out of
  // sight, gone at the next automatic refresh) and kept an earlier lesson's link under the form. The
  // same steps in a US Eastern and a Taiwan browser, on a laptop-sized window. The link's key is
  // only compared in the browser, never printed or saved; screenshots mask the link.
  await check('adding a lesson: the button says why it waits; a refusal is said next to it, marks and focuses the field and stays through the automatic refresh; a used code (a cancelled lesson\'s too) is said as used; an earlier link is hidden once the form changes or an add is refused; US Eastern and Taiwan browsers alike', async () => {
    const sent = {};
    // Three hours from now in US Eastern: inside the list's 24 hours at any time of day.
    const soon = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      .formatToParts(Date.now() + 3 * 3600_000).map(part => [part.type, part.value]));
    for (const [label, timezoneId, letter] of [['us-eastern', 'America/New_York', 'E'], ['taiwan', 'Asia/Taipei', 'T']]) {
      const formContext = await context({ email: owner, timezoneId, viewport: { width: 1366, height: 768 } });
      const page = await formContext.newPage();
      const unexpected = [], statuses = [];
      page.on('console', message => { if (message.type() === 'error' && !/Failed to load resource: the server responded with a status of 409/.test(message.text())) unexpected.push(message.text().replace(/#k=[A-Za-z0-9_-]+/g, '#k=[hidden]')); });
      page.on('pageerror', error => unexpected.push(error.message));
      page.on('response', item => { if (new URL(item.url()).pathname === '/api/admin/classrooms') statuses.push(`${item.request().method()} ${item.status()}`); });
      page.on('dialog', dialog => dialog.accept());
      await page.goto(`${origin}/admin/classrooms`);
      const panel = page.locator('.classroom-add-panel');
      const add = panel.locator('[data-add-lesson]');
      const field = name => panel.locator(`[data-field="${name}"] input`);
      const inWindow = async locator => { const box = await locator.boundingBox(); return Boolean(box && box.y >= 0 && box.y + box.height <= 768); };
      const posts = () => statuses.filter(item => item.startsWith('POST')).length;
      const fill = async code => {
        await panel.getByLabel('時區', { exact: true }).selectOption('America/New_York');
        await field('date').fill(`${soon.year}-${soon.month}-${soon.day}`);
        await panel.getByLabel('開始時間：時').selectOption(soon.hour);
        await panel.getByLabel('開始時間：分').selectOption(soon.minute);
        await field('minutes').fill('60');
        await field('code').fill(code);
        await field('tutorCode').fill(`TEST-FT${letter}`);
        await field('tutorEmail').fill(tutor);
        await field('studentCode').fill(`TEST-FS${letter}`);
      };
      await fill(linkLesson.code);
      // Not ticked: the button waits and says why, right under it.
      await expect(add).toBeDisabled();
      await expect(panel.locator('[data-add-blocked="confirm"]')).toHaveText('請先勾選上方的「我已確認日期、時區和開始時間」，才能新增課程。');
      // Looking at the button (as the person does when pressing it), its reason is in the window with it.
      await add.scrollIntoViewIfNeeded();
      expect(await inWindow(add) && await inWindow(panel.locator('[data-add-blocked="confirm"]'))).toBe(true);
      // Ticked, with the code of the lesson cancelled above: said as a used code, next to the button.
      await panel.getByRole('checkbox', { name: /我已確認日期、時區和開始時間/ }).check();
      await expect(panel.locator('[data-add-blocked]')).toHaveCount(0);
      await add.click();
      const problem = panel.locator('[data-add-problem="codeTaken"]');
      await expect(problem).toHaveText(`課程沒有建立。課程代碼「${linkLesson.code}」已被其他課程使用（包括已取消、以及不在清單上的課程），請換一個新的代碼。`);
      await expect(field('code')).toHaveAttribute('aria-invalid', 'true');
      await expect(field('code')).toBeFocused();
      await expect(panel.locator('[data-field="code"] .classroom-field-error')).toContainText('已被其他課程使用');
      expect(await inWindow(problem)).toBe(true);
      await expect(page.locator('.admin-alert')).toHaveCount(0);
      expect(await page.content()).not.toContain('其他管理員已更改此資料');
      if (letter === 'E') {
        // The overview refreshes itself every 15 seconds; the refusal stays.
        const before = statuses.filter(item => item === 'GET 200').length;
        await page.waitForTimeout(17_000);
        expect(statuses.filter(item => item === 'GET 200').length).toBeGreaterThan(before);
        await expect(problem).toBeVisible();
      }
      // A code this page can already tell is wrong: said and marked, and nothing is sent.
      const sentBefore = posts();
      await field('code').fill('has space');
      await expect(problem).toHaveCount(0);
      await add.click();
      await expect(panel.locator('[data-add-problem="fields"]')).toHaveText('課程沒有建立。請修正標示的欄位：課程代碼。');
      await expect(panel.locator('[data-field="code"] .classroom-field-error')).toHaveText('只能用英文字母、數字和「-」，1 到 40 個字元，不能有空格。');
      expect(posts()).toBe(sentBefore);
      // A new code: added, with the lesson's own code on the result and on its link.
      const code = `TEST-F${letter}1`;
      await field('code').fill(code);
      const [answer] = await Promise.all([page.waitForResponse(item => new URL(item.url()).pathname === '/api/admin/classrooms' && item.request().method() === 'POST'), add.click()]);
      expect(answer.status()).toBe(201);
      const body = JSON.parse(answer.request().postData());
      sent[label] = { date: body.date, time: body.time, timeZone: body.timeZone };
      await expect(panel.locator(`[data-created="${code}"]`)).toContainText(`已建立 ${code}`);
      const box = page.locator(`.classroom-link[data-link-code="${code}"][data-link-kind="created"]`);
      await expect(box).toContainText(`已建立課程 ${code}。這堂課的學生專屬連結`);
      await expect(box.getByRole('button', { name: '複製連結' })).toBeVisible();
      const key = await box.locator('code').evaluate(node => new URL(node.textContent).hash.slice(3));
      expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
      await expect(panel.locator('[data-add-problem]')).toHaveCount(0);
      // The form changes for the next lesson: the link and its copy button are gone, and the page says whose.
      await field('code').fill('TEST-NEXT');
      await expect(page.locator('.classroom-link')).toHaveCount(0);
      await expect(page.getByRole('button', { name: '複製連結' })).toHaveCount(0);
      await expect(page.locator(`[data-link-hidden="${code}"]`)).toContainText(`課程 ${code} 的學生連結已隱藏`);
      expect((await page.content()).includes(key), 'the hidden link is no longer in the page').toBe(false);
      // A reissued link (an existing lesson's own feature) is shown as before, under its code; a
      // refused add right after it hides it as well.
      await fill(linkLesson.code);
      await panel.getByRole('checkbox', { name: /我已確認日期、時區和開始時間/ }).check();
      await page.locator('.classroom-lessons tr', { hasText: code }).getByRole('button', { name: '重發學生連結', exact: true }).click();
      const reissued = page.locator(`.classroom-link[data-link-code="${code}"][data-link-kind="reissued"]`);
      await expect(reissued).toContainText(`課程 ${code} 的新學生連結`);
      // Round 18f: shown right under the lesson's row, where it was asked for (not at the form).
      await expect(reissued).toHaveAttribute('data-link-in', 'row');
      await expect(page.locator('.classroom-lessons tr.classroom-link-row .classroom-link')).toHaveCount(1);
      const newKey = await reissued.locator('code').evaluate(node => new URL(node.textContent).hash.slice(3));
      expect(newKey === key).toBe(false);
      await add.click();
      await expect(panel.locator('[data-add-problem="codeTaken"]')).toBeVisible();
      await expect(page.locator('.classroom-link')).toHaveCount(0);
      expect((await page.content()).includes(newKey), 'the refused add hid the reissued link').toBe(false);
      // The list says what it shows, in each language.
      await expect(page.locator('[data-list-window]')).toHaveText('這份清單只列出前後 24 小時內的課程。新的課程代碼不能和以前建立過的任何課程相同，包括沒有列在這裡和已取消的課程。');
      if (letter === 'T') {
        await page.getByRole('button', { name: 'EN', exact: true }).click();
        await expect(page.locator('[data-list-window]')).toContainText('This list shows only lessons from 24 hours ago to 24 hours ahead.');
        // The line under the button follows the language too.
        await expect(panel.locator('[data-add-problem="codeTaken"]')).toHaveText(`The lesson was not added. The lesson code "${linkLesson.code}" is already used by another lesson (cancelled lessons and lessons not in the list count too). Choose a new code.`);
        await page.getByRole('button', { name: '简', exact: true }).click();
        await expect(page.locator('[data-list-window]')).toContainText('这份列表只列出前后 24 小时内的课程。');
        await expect(panel.locator('[data-add-problem="codeTaken"]')).toContainText(`课程代码「${linkLesson.code}」已被其他课程使用`);
        await page.getByRole('button', { name: '繁', exact: true }).click();
      }
      await screenshotSafely(page, { path: path.join(directory, `10-add-lesson-${label}.png`), mask: [page.locator('.classroom-link code')] });
      expect(unexpected).toEqual([]);
      expect(statuses.filter(item => item.endsWith(' 429'))).toEqual([]);
      expect(statuses.filter(item => item === 'POST 409')).toHaveLength(2);
      await formContext.close();
    }
    // The browser's own time zone changes nothing in what is sent.
    expect(sent['us-eastern']).toEqual(sent.taiwan);
    expect(sent.taiwan).toEqual({ date: `${soon.year}-${soon.month}-${soon.day}`, time: `${soon.hour}:${soon.minute}`, timeZone: 'America/New_York' });
  });

  await check('codes only, nothing sent to another site, no unexpected browser errors', async () => {
    const shown = await admin.evaluate(async () => JSON.stringify(await (await fetch('/api/admin/classrooms')).json()));
    for (const value of [tutor, lesson.key, linkLesson.key, linkLesson.newKey, 'Synthetic Display Name', '203.0.113.7']) expect(shown).not.toContain(value);
    expect(report.externalRequests).toEqual([]);
    expect(consoleProblems).toEqual([]);
    expect(limited).toEqual([]);
  });
  report.status = 'passed';
} catch (error) {
  failure = error;
  report.status = 'failed';
  console.error(server.logs().slice(-4000));
} finally {
  report.finishedAt = new Date().toISOString();
  await writeFile(path.join(directory, 'report.json'), `${redactLinks(JSON.stringify(report, null, 2))}\n`);
  await browser?.close();
  server.child.kill();
  console.log(`Classroom evidence (synthetic): ${directory}`);
}
if (failure) throw withoutLinkKeys(failure);
