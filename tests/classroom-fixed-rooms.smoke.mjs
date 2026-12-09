// Classroom 3.0 round 3 (2026-11-21): a fixed room's link in a browser, end to end with synthetic
// data: the built application, disposable local storage and test-only sessions; the synthetic
// provider stands in for Zoom. The iHear teacher (an owner) makes a room and gets its link once; a
// student opens it, types a first name and waits; the teacher lets them in and the student enters
// the room's lesson; the same name again is just another person waiting; a replaced link lets
// nobody new in; a person taken out leaves. Proves our pages and checks, not Zoom.
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium, expect as playwrightExpect } from '@playwright/test';
import { redactLinks, withoutLinkKeys, screenshotSafely, localContext, startAcademyServer } from './helpers/academy-smoke.mjs';

const expect = playwrightExpect.configure({ timeout: 15_000 });
// An Android phone's browser, as lib/classroom-capabilities.ts tells a phone (R9).
const ANDROID_PHONE = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const secret = 'classroom-rooms-local-acceptance-only';
const owner = 'rooms-owner@example.test';
// Round 16: the room channel's three switches as this run was started with them (they are not set
// here): off is the site today; on, the room's own chat is in the panel and its own board replaces
// Zoom's (one board per room), and everything else (entry, room management, video) is the same.
const ROOM_CHAT_ON = process.env.CLASSROOM_ROOM_CHAT === 'on';
const ROOM_BOARD_ON = process.env.CLASSROOM_ROOM_BOARD === 'on';
console.log(`room channel switches: board ${ROOM_BOARD_ON ? 'on' : 'off'}, chat ${ROOM_CHAT_ON ? 'on' : 'off'}, turn ${process.env.CLASSROOM_ROOM_SHARE_TURN === 'on' ? 'on' : 'off'}`);
Object.assign(process.env, {
  CLASSROOM_PROVIDER: 'synthetic', CLASSROOM_DRIVE: 'local', CLASSROOM_WEBHOOK_SECRET: 'classroom-rooms-webhook-local-only',
  CLASSROOM_SYNTHETIC_SECRET: 'classroom-rooms-token-local-only', VERCEL_ENV: '', CLASSROOM_MULTI_RECORDING: '', CLASSROOM_FIXED_ROOMS: 'on', CLASSROOM_FIXED_ROOM_RECORDING: '',
  // 2026-12-03: marks on a shared screen offered (R3c); the production site leaves this unset for now.
  CLASSROOM_SHARE_MARKS: 'on',
});
const server = await startAcademyServer({ port: 3266, secret, owners: [owner], name: 'classroom-rooms' });
const { origin, directory } = server;
const report = { startedAt: new Date().toISOString(), origin, synthetic: true, zoomVerified: false, checks: [], externalRequests: [], pageProblems: [], status: 'running' };
let browser, failure;

async function check(id, name, action) {
  try { await action(); report.checks.push({ id, name, status: 'PASS' }); console.log(`PASS ${id} ${name}`); }
  catch (error) { report.checks.push({ id, name, status: 'FAIL', error: error.message }); throw error; }
}
const context = options => localContext(browser, origin, { external: report.externalRequests, secret, locale: 'zh-TW', ...options });
// Refusals the checks provoke on purpose (a replaced link, a revoked key) are not page problems, and
// neither is the connection R1b cuts on purpose, while it does.
let cuttingAnswers = false;
// Round 18l: R2 types a Chinese name on purpose, which the door refuses (400) while it is tried.
let refusingName = false;
// 2026-12-03: R11 opens a deleted room's link on purpose, whose door finds no room (404).
let openingDeleted = false;
// 2026-12-05: R2b answers the door's room information with an error on purpose (503).
let failingInfo = false;
const expectedRefusal = text => /Failed to load resource: the server responded with a status of (403|409|410)/.test(text)
  || (refusingName && /Failed to load resource: the server responded with a status of 400/.test(text))
  || (failingInfo && /Failed to load resource: the server responded with a status of 503/.test(text))
  || (openingDeleted && /Failed to load resource: the server responded with a status of 404/.test(text))
  || (cuttingAnswers && /net::ERR_CONNECTION_FAILED/.test(text));
// The Drive card (2026-11-29) asks its API on every load of the owner's page; a site without the site's
// own Drive grant (CLASSROOM_DRIVE_GRANT=site; this one files locally) answers 404 and the card stays
// hidden, by design. Only that one address's 404 is expected. And /classroom (where R9's people paste
// their link, 2026-12-02) asks for the visitor's own lessons: 401 is how it learns nobody is signed in.
const EXPECTED_ANSWERS = { '/api/admin/classrooms/drive': 404, '/api/classroom/my-lessons': 401 };
const expectedDriveCardAnswer = message => {
  const status = Number(/status of (\d{3})/.exec(message.text())?.[1]);
  return Boolean(status) && EXPECTED_ANSWERS[new URL(message.location().url || 'about:blank', origin).pathname] === status;
};
function watch(page, who) {
  page.on('console', message => { if (message.type() === 'error' && !expectedRefusal(message.text()) && !expectedDriveCardAnswer(message)) report.pageProblems.push(`${who}: ${message.text()}`); });
  page.on('pageerror', error => report.pageProblems.push(`${who}: ${error.message}`));
  page.on('dialog', dialog => dialog.accept());
  return page;
}
const shot = (page, name) => screenshotSafely(page, { path: path.join(directory, `${name}.png`), fullPage: true });

try {
  browser = await chromium.launch({ headless: process.env.IHEAR_HEADED !== '1' });
  const admin = watch(await (await context({ email: owner })).newPage(), 'owner');
  const roomCard = () => admin.locator('[data-room="Room 1"]');
  let link, oldLink, ann;

  await check('R1', '老師在後台建立固定教室：連結只顯示這一次', async () => {
    await admin.goto(`${origin}/admin/classrooms/rooms`);
    await admin.getByLabel('教室名稱（例如 Room 1）').fill('Room 1');
    // Round 18: rooms made on the page are direct by default; this check is about the owner letting people in.
    await admin.locator('[data-room-direct-choice] input[type="checkbox"]').uncheck();
    await admin.getByRole('button', { name: '建立教室' }).click();
    const shown = admin.locator('[data-room-link] code');
    await expect(shown).toContainText('/classroom/r/FR-');
    link = (await shown.innerText()).trim();
    expect(new URL(link).hash).toMatch(/^#k=[A-Za-z0-9_-]{43}$/);
    // 2026-11-29: the room's tutor link, in a box of its own, shown this once too.
    const tutorShown = admin.locator('[data-room-tutor-link] code');
    await expect(tutorShown).toContainText('/classroom/r/FR-');
    const tutorLink = (await tutorShown.innerText()).trim();
    expect(new URL(tutorLink).pathname).toBe(new URL(link).pathname);
    expect(new URL(tutorLink).hash).toMatch(/^#k=[A-Za-z0-9_-]{43}$/);
    expect(tutorLink).not.toBe(link);
    await expect(admin.locator('[data-room-tutor-link]')).toContainText('只交給小老師');
    await shot(admin, 'r1-created');
    await admin.getByRole('button', { name: '我已經記下連結' }).click();
    await expect(admin.locator('[data-room-link]')).toHaveCount(0);
    await expect(admin.locator('[data-room-tutor-link]')).toHaveCount(0);
    await admin.reload();
    await expect(roomCard()).toBeVisible();
    await expect(admin.locator('[data-room-link]')).toHaveCount(0);
    await expect(roomCard().locator('[data-tutor-link-version]')).toHaveText('小老師連結第 1 版');
    // The tutor link is replaced on its own: a new one, shown once in the card; the room's link stays.
    await roomCard().getByRole('button', { name: '更換小老師連結' }).click();
    await expect(roomCard().locator('[data-room-tutor-link] code')).toContainText('/classroom/r/FR-');
    expect((await roomCard().locator('[data-room-tutor-link] code').innerText()).trim()).not.toBe(tutorLink);
    await expect(roomCard().locator('[data-room-link]')).toHaveCount(0);
    await admin.getByRole('button', { name: '我已經記下連結' }).click();
    await expect(roomCard().locator('[data-tutor-link-version]')).toHaveText('小老師連結第 2 版');
  });

  // Round 7 (2026-11-21): one room's change whose answer never arrives (the server made it).
  await check('R1b', '建立教室時連線中斷（伺服器已經建立，頁面沒收到結果）：頁面說教室已經建立、連結沒有送到，請按「更換連結」；名稱保留、不會自己再送一次；更換後拿到新連結', async () => {
    const api = '**/api/admin/classrooms/rooms';
    const posts = [];
    await admin.route(api, async route => {
      if (route.request().method() !== 'POST') return route.continue();
      posts.push(route.request().postDataJSON()?.action);
      await route.fetch();
      return route.abort('connectionfailed');
    });
    cuttingAnswers = true;
    try {
      await admin.getByLabel('教室名稱（例如 Room 1）').fill('Room 2');
      // Round 18: rooms made on the page are direct by default; this check is about the owner letting people in.
      await admin.locator('[data-room-direct-choice] input[type="checkbox"]').uncheck();
      await admin.getByRole('button', { name: '建立教室' }).click();
      await expect(admin.getByText('教室「Room 2」已經建立，但它的連結沒有送到這個頁面（沒有人看過這個連結）。請在這間教室按「更換連結」，取得新的連結；小老師連結也請按「更換小老師連結」。')).toBeVisible();
      await expect(admin.getByLabel('教室名稱（例如 Room 1）')).toHaveValue('Room 2');
      await expect(admin.locator('[data-room="Room 2"]')).toHaveCount(1);
      await expect(admin.locator('[data-room-link]')).toHaveCount(0);
      expect(posts).toEqual(['create']);
    } finally {
      cuttingAnswers = false;
      await admin.unroute(api);
    }
    await admin.locator('[data-room="Room 2"]').getByRole('button', { name: '更換連結' }).click();
    await expect(admin.locator('[data-room-link] code')).toContainText('/classroom/r/FR-');
    await admin.getByRole('button', { name: '我已經記下連結' }).click();
    await admin.getByLabel('教室名稱（例如 Room 1）').fill('');
  });

  const kyle = watch(await (await context({})).newPage(), 'student-kyle');
  await check('R2', '學生打開連結：網址裡的金鑰立刻拿掉；輸入英文名字後等待，還沒有進教室', async () => {
    await kyle.goto(link);
    await expect(kyle.getByLabel(/Your English Name/)).toBeVisible();
    expect(new URL(kyle.url()).hash).toBe('');
    // Round 18l (the user, 2026-11-28, the entry page's concept image): a welcome, the classroom's name,
    // no tick box; the recording notice only where the room's lessons are recorded (not here).
    await expect(kyle.locator('.classroom-join-welcome')).toHaveText('歡迎來到你的教室');
    await expect(kyle.locator('[data-room-label] strong')).not.toBeEmpty();
    await expect(kyle.locator('[data-room-recorded]')).toHaveCount(0);
    await expect(kyle.locator('input[type="checkbox"]')).toHaveCount(0);
    // 2026-12-02 (the user: 這應該不要顯示吧，刪掉): no note under the name that it "is not a sign-in".
    await expect(kyle.getByText('不是登入')).toHaveCount(0);
    await expect(kyle.locator('.classroom-join-note')).toHaveCount(0);
    // 2026-12-03 (the user, with the teacher): whom to ask, one plain line on every step of the door.
    await expect(kyle.locator('[data-room-help]')).toHaveText('有問題請聯絡 iHear Team（簡訊、LINE、WeChat 等），聯絡方式詳見上課通知。');
    await shot(kyle, 'r2-door');
    // 2026-12-04: the line wraps after its punctuation, never inside 聯絡方式 (keep-all), here and on a phone.
    const wordLines = () => kyle.locator('[data-room-help]').evaluate((element) => {
      const text = element.firstChild, at = text.data.indexOf('聯絡方式'), range = document.createRange();
      range.setStart(text, at);
      range.setEnd(text, at + 4);
      const style = getComputedStyle(element);
      const inner = element.getBoundingClientRect().height - parseFloat(style.paddingTop) - parseFloat(style.borderTopWidth);
      return { tops: new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size, lines: Math.round(inner / parseFloat(style.lineHeight)) };
    });
    const doorSize = kyle.viewportSize() ?? { width: 1280, height: 900 };
    for (const width of [doorSize.width, 360, 320]) {
      await kyle.setViewportSize({ width, height: doorSize.height });
      const measured = await wordLines();
      expect(measured.tops, `聯絡方式 on one line at ${width}px (${measured.lines} lines)`).toBe(1);
      if (width === 360) await shot(kyle, 'r2-door-360');
    }
    await kyle.setViewportSize(doorSize);
    // A Chinese name is refused at the door now, with the reason (the 400 it gets is expected here).
    refusingName = true;
    await kyle.getByLabel(/Your English Name/).fill('小明');
    await kyle.getByRole('button', { name: '進入教室' }).click();
    await expect(kyle.locator('[data-room-problem]')).toContainText('請用英文字母輸入名字');
    refusingName = false;
    await kyle.getByLabel(/Your English Name/).fill('  Kyle ');
    await kyle.getByRole('button', { name: '進入教室' }).click();
    await expect(kyle.locator('[data-room-waiting]')).toBeVisible();
    await expect(kyle.locator('[data-room-help]')).toBeVisible();
    await shot(kyle, 'r2-waiting');
    await expect(roomCard().locator('[data-waiting-person="Kyle"]')).toBeVisible();
    // A reload keeps waiting with the same request, never a second one.
    await kyle.reload();
    await expect(kyle.locator('[data-room-waiting]')).toBeVisible();
    await expect(roomCard().locator('[data-waiting-person]')).toHaveCount(1);
  });

  // 2026-12-05: nobody asks to come in before the room's information (its name, its recording notice)
  // is on the page; when it does not come, the page says so and asks for a reload.
  await check('R2b', '讀不到教室資訊時（網站暫時出錯）：說「讀不到這間教室的資訊…請重新整理這一頁」，填了名字也不能按「進入教室」；重新整理、讀到之後就可以按', async () => {
    const ivyContext = await context({});
    const ivy = watch(await ivyContext.newPage(), 'student-ivy');
    failingInfo = true;
    let asked = 0;
    await ivy.route('**/door/info', route => { asked += 1; return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ ok: false }) }); });
    await ivy.goto(link);
    await expect(ivy.locator('[data-room-info-failed]')).toHaveText('讀不到這間教室的資訊，所以還不能進入。請重新整理這一頁。');
    expect(asked).toBeGreaterThan(0);
    await expect(ivy.locator('[data-room-label]')).toHaveCount(0);
    await ivy.getByLabel(/Your English Name/).fill('Ivy');
    await expect(ivy.getByRole('button', { name: '進入教室' })).toBeDisabled();
    await expect(ivy.locator('[data-room-help]')).toBeVisible();
    await shot(ivy, 'r2b-info-failed');
    await ivy.unroute('**/door/info');
    failingInfo = false;
    // The key was kept when the address lost it, so a reload asks again with it.
    await ivy.reload();
    await expect(ivy.locator('[data-room-label] strong')).not.toBeEmpty();
    await expect(ivy.locator('[data-room-info-failed]')).toHaveCount(0);
    await ivy.getByLabel(/Your English Name/).fill('Ivy');
    await expect(ivy.getByRole('button', { name: '進入教室' })).toBeEnabled();
    // Never sent: the room still has only Kyle waiting.
    await expect(roomCard().locator('[data-waiting-person]')).toHaveCount(1);
    await ivyContext.close();
  });

  await check('R3', '老師讓他進入：學生自動到教室頁並進入；按「開啟聲音」聽得到；沒有聊天（沒有主持人，D-14）；可以舉手、自己放下（使用者 11/24 開放）', async () => {
    await roomCard().locator('[data-waiting-person="Kyle"]').getByRole('button', { name: '讓他進入', exact: true }).click();
    await expect(roomCard().locator('[data-in-room-person="Kyle"]')).toBeVisible();
    await expect(kyle).toHaveURL(new RegExp(`${origin}/classroom/L-[0-9a-f]{32}$`));
    await kyle.getByRole('button', { name: '進入教室' }).click();
    await expect(kyle.locator('.room2-top .classroom-room-connection')).toHaveText('已連線');
    const sound = kyle.locator('[data-sound]');
    await expect(sound).toHaveAttribute('data-sound', 'off');
    await sound.getByRole('button', { name: '開啟聲音', exact: true }).click();
    await expect(sound).toHaveCount(0);
    // Zoom's chat stays off in a fixed room; with the room channel's chat on, the room's own chat is
    // offered (the toolbar's chat button; the panel's tab is hidden until the panel opens).
    await expect(kyle.getByRole('tab', { name: /聊天/ })).toHaveCount(0);
    await expect(kyle.locator('[data-control="chat"]')).toHaveCount(ROOM_CHAT_ON ? 1 : 0);
    // The user, 2026-11-24: raised hands are on in a fixed room (Zoom's command channel needs no
    // host; W1 on real Zoom). The person raises and lowers their own hand.
    const hand = kyle.locator('[data-control="hand"]');
    await expect(hand).toHaveAttribute('aria-pressed', 'false');
    await hand.click();
    await expect(hand).toHaveAttribute('aria-pressed', 'true');
    await shot(kyle, 'r3-in-room');
    await hand.click();
    await expect(hand).toHaveAttribute('aria-pressed', 'false');
  });

  // D-14 (2026-11-21): the teacher's rule, "the same teaching tools for everyone, management kept
  // apart". The test classroom plays Zoom's answers; real Zoom's own answers without a host are
  // still to be seen in a real session.
  await check('R3b', 'D-14：教學功能大家一樣：電腦上每個人都有「分享畫面」，別人分享時不能搶；白板只在 Zoom 允許時出現，自己開的白板一定能關；教室頁沒有任何管理按鈕', async () => {
    const shareButton = kyle.locator('[data-tool="share"]');
    const boardButton = kyle.locator('[data-tool="whiteboard"]');
    // 2026-12-06 (the user: 「先在本機做前兩項」): a grey share button says why in the word under its
    // icon, not only on hover; the whole sentence stays its name.
    const shareWord = shareButton.locator('.classroom-room-iconlabel');
    await expect(shareButton).toBeEnabled();
    await expect(shareButton).toHaveAttribute('data-share-why', 'none');
    await expect(shareWord).toHaveText('分享畫面');
    await expect(boardButton).toHaveCount(0);
    const panel = kyle.locator('details.classroom-room-simulator');
    await panel.locator('summary').click();
    const play = name => panel.getByRole('button', { name, exact: true }).click();
    await play('對方分享畫面');
    await expect(shareButton).toBeDisabled();
    await expect(shareButton).toHaveAttribute('aria-label', '其他人正在分享畫面；等對方停止分享後，才能分享你的畫面。');
    await expect(shareButton).toHaveAttribute('data-share-why', 'busy');
    await expect(shareWord).toHaveText('別人在分享');
    await shot(kyle, 'r3b-share-busy-word');
    await play('對方停止分享');
    await expect(shareButton).toBeEnabled();
    await expect(shareButton).toHaveAttribute('data-share-why', 'none');
    await expect(shareWord).toHaveText('分享畫面');
    await shareButton.click();
    await expect(shareButton).toHaveAttribute('aria-pressed', 'true');
    await shareButton.click();
    await expect(shareButton).toHaveAttribute('aria-pressed', 'false');
    if (ROOM_BOARD_ON) {
      // Round 18c (load check 2026-11-27): with the room channel on, the lesson's status comes in the
      // channel's answers, so the page sends no status request of its own (it did every 15 s).
      const statusAsked = [];
      const onRequest = request => { if (request.method() === 'POST' && /^\/api\/classroom\/L-[0-9a-f]{32}\/status$/.test(new URL(request.url()).pathname)) statusAsked.push(request.url()); };
      kyle.on('request', onRequest);
      await kyle.waitForTimeout(17_000);
      kyle.off('request', onRequest);
      expect(statusAsked).toEqual([]);
      // The student link: Zoom's whiteboard is never offered, whatever Zoom allows; the room's own is
      // (2026-11-29: people who come in with the room's tutor link get Zoom's too, R9).
      await play('Zoom 讓所有人開白板');
      await expect(boardButton).toHaveCount(0);
      await expect(kyle.locator('[data-room-board-toggle]')).toHaveCount(1);
      // 2026-11-29 (the user: 「一進來先不要開白板，用 Zoom 白板」): the room's board begins closed; a press
      // opens it for the room. It covers Zoom's part of the stage, which is never display: none (a Zoom
      // whiteboard started in a container sized only afterwards sent its first picture only).
      await expect(kyle.locator('[data-room-board-stage]')).toHaveCount(0);
      await expect(kyle.locator('[data-room-board-toggle]')).toHaveAttribute('aria-label', '開啟白板（全班一起）');
      await kyle.locator('[data-room-board-toggle]').click();
      await expect(kyle.locator('[data-room-board-stage]')).toHaveCount(1);
      await expect(kyle.locator('.classroom-vendor-stage')).toHaveAttribute('data-covered', '');
      await expect(kyle.locator('.classroom-vendor-stage[hidden]')).toHaveCount(0);
      await shot(kyle, 'r3b-room-board');
      // Closed again for the room (2026-12-06): R3c's marks show only beside a shared screen on the
      // stage, never over the room's board; left open, R3c failed with all three switches on (R3c came
      // 12/03, after this board step of 11/29).
      await expect(kyle.locator('[data-room-board-toggle]')).toHaveAttribute('aria-label', '關閉白板（全班一起）');
      await kyle.locator('[data-room-board-toggle]').click();
      await expect(kyle.locator('[data-room-board-stage]')).toHaveCount(0);
    } else {
    await play('Zoom 讓所有人開白板');
    await expect(boardButton).toBeEnabled();
    await play('對方開啟白板');
    await expect(boardButton).toBeDisabled();
    await play('對方關閉白板');
    await boardButton.click();
    await expect(boardButton).toHaveAttribute('aria-pressed', 'true');
    // Round 18o (2026-11-28; round 18 took the stage full screen here, which the user found
    // inconvenient): opening Zoom's board leaves the page as it is (the stage bar's full screen shows
    // Zoom's whole menu when wanted, the user's choice of 2026-11-28 ~21:15).
    await expect(kyle.locator('.room2')).toHaveAttribute('data-zoom-board', 'on');
    await kyle.waitForTimeout(300);
    expect(await kyle.evaluate(() => document.fullscreenElement)).toBe(null);
    await shot(kyle, 'r3b-whiteboard');
    await play('Zoom 只讓主持人開白板');
    await expect(boardButton).toHaveAttribute('aria-pressed', 'true');
    await boardButton.click();
    await expect(boardButton).toHaveCount(0);
    }
    // Management stays on the owner's admin page: nothing here lowers hands, takes anyone out or ends
    // the lesson (the simulation panel, which names such cases, is closed first).
    await panel.locator('summary').click();
    await expect(kyle.getByRole('button', { name: /放下|請出|結束|移除/ })).toHaveCount(0);
  });

  // 2026-12-06 (the user: 「先在本機做前兩項」): the lesson's information names the device kind and the
  // browser this page sees, and whether it can share at all, without unfolding anything.
  await check('R3s', '課堂資訊直接寫出這台裝置和瀏覽器，以及這台能不能分享畫面', async () => {
    await kyle.getByRole('button', { name: '更多', exact: true }).click();
    await expect(kyle.locator('#classroom-more [data-share-why]')).toHaveCount(0);
    await kyle.getByRole('menuitem', { name: '課堂資訊' }).click();
    const facts = kyle.locator('[data-device-facts]');
    await expect(facts).toBeVisible();
    await expect(facts).toHaveAttribute('data-device-facts', 'desktop');
    await expect(facts).toHaveAttribute('data-browser', 'chrome');
    await expect(facts.locator('div').first().locator('dt')).toHaveText('這台裝置');
    await expect(facts.locator('div').first().locator('dd')).toHaveText('電腦・Chrome');
    await expect(facts.locator('[data-share-here]')).toHaveAttribute('data-share-here', 'none');
    await expect(facts.locator('[data-share-here] dd')).toHaveText('可以（同一時間只能一個人分享）');
    await shot(kyle, 'r3s-lesson-info');
    await kyle.getByRole('button', { name: '關閉課堂資訊' }).click();
    await expect(facts).toBeHidden();
  });

  // 2026-12-03 (the user: Zoom's tools beside a shared screen): this run offers marks (CLASSROOM_SHARE_MARKS).
  // The test classroom plays the states only; Zoom's own drawing needs a real-Zoom sitting.
  await check('R3c', '分享畫面旁的畫記工具列：沒有分享時不出現；自己分享時有「畫記」，按下後有畫筆、螢光筆、形狀、印章、聚光燈、顏色、復原、重做和清除全部；看別人分享時沒有聚光燈和清除全部；結束畫記或分享結束，工具就收起來', async () => {
    const shareButton = kyle.locator('[data-tool="share"]');
    const bar = kyle.locator('.room2-annot');
    const toggle = bar.locator('[data-mark-toggle]');
    await expect(bar).toHaveCount(0);
    await shareButton.click();
    await expect(shareButton).toHaveAttribute('aria-pressed', 'true');
    await expect(bar).toBeVisible();
    await expect(toggle).toContainText('畫記');
    await expect(bar.locator('[data-mark-tool]')).toHaveCount(0);
    await toggle.click();
    await expect(bar).toHaveAttribute('data-marks', 'on');
    await expect(toggle).toContainText('結束畫記');
    await expect(bar.locator('[data-mark-tool="pen"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(bar.locator('[data-mark-color="red"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(bar.locator('[data-mark-tool]')).toHaveCount(13);
    await expect(bar.locator('[data-mark-tool="spotlight"]')).toHaveAttribute('aria-label', '聚光燈');
    await bar.locator('[data-mark-tool="highlighter"]').click();
    await expect(bar.locator('[data-mark-tool="highlighter"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(bar.locator('[data-mark-tool="pen"]')).toHaveAttribute('aria-pressed', 'false');
    await bar.locator('[data-mark-color="blue"]').click();
    await expect(bar.locator('[data-mark-color="blue"]')).toHaveAttribute('aria-pressed', 'true');
    for (const name of ['復原', '重做', '清除我的記號', '清除全部記號']) await expect(bar.getByRole('button', { name })).toBeVisible();
    await shot(kyle, 'r3c-marks-sharing');
    await toggle.click();
    await expect(bar).toHaveAttribute('data-marks', 'off');
    await expect(bar.locator('[data-mark-tool]')).toHaveCount(0);
    await toggle.click();
    await expect(bar).toHaveAttribute('data-marks', 'on');
    await shareButton.click();
    await expect(shareButton).toHaveAttribute('aria-pressed', 'false');
    await expect(bar).toHaveCount(0);
    const panel = kyle.locator('details.classroom-room-simulator');
    await panel.locator('summary').click();
    const play = name => panel.getByRole('button', { name, exact: true }).click();
    await play('對方分享畫面');
    await expect(bar).toBeVisible();
    await toggle.click();
    await expect(bar).toHaveAttribute('data-marks', 'on');
    await expect(bar.locator('[data-mark-tool]')).toHaveCount(12);
    await expect(bar.locator('[data-mark-tool="spotlight"], [data-mark-clear="all"]')).toHaveCount(0);
    await expect(bar.getByRole('button', { name: '清除我的記號' })).toBeVisible();
    await shot(kyle, 'r3c-marks-viewing');
    await play('對方停止分享');
    await expect(bar).toHaveCount(0);
    await panel.locator('summary').click();
  });

  await check('R4', '另一個人輸入同一個名字：只是另一位等待中的人（老師看到 kyle B），被婉拒後看到說明，進不了教室', async () => {
    const other = watch(await (await context({})).newPage(), 'student-impostor');
    await other.goto(link);
    await other.getByLabel(/Your English Name/).fill('kyle');
    await other.getByRole('button', { name: '進入教室' }).click();
    await expect(other.locator('[data-room-waiting]')).toBeVisible();
    const waiting = roomCard().locator('[data-waiting-person="kyle B"]');
    await expect(waiting).toBeVisible();
    await waiting.getByRole('button', { name: '不讓他進入' }).click();
    await expect(other.locator('[data-room-final]')).toHaveText('老師沒有讓你進入這間教室。如果有問題，請聯絡老師。');
    await expect(other.locator('[data-room-help]')).toBeVisible();
    await expect(roomCard().locator('[data-in-room-person]')).toHaveCount(1);
  });

  await check('R5', '更換連結：舊連結一打開就看到「連結已經更換」；已經在教室裡的人不受影響；新連結可以用', async () => {
    oldLink = link;
    await roomCard().getByRole('button', { name: '更換連結' }).click();
    // Round 18d (the user, 2026-11-27): a link made from a room's card is shown in that card.
    await expect(roomCard().locator('[data-room-link][data-room-link-in="card"] code')).toContainText('/classroom/r/FR-');
    const shown = admin.locator('[data-room-link] code');
    await expect(shown).toContainText('/classroom/r/FR-');
    link = (await shown.innerText()).trim();
    expect(link).not.toBe(oldLink);
    await admin.getByRole('button', { name: '我已經記下連結' }).click();
    const late = watch(await (await context({})).newPage(), 'student-old-link');
    await late.goto(oldLink);
    // Round 18l: the door asks with the link first, so an old link says so before any name is typed.
    await expect(late.locator('[data-room-final]')).toHaveText('這個教室連結已經更換。請向老師要新的連結。');
    await expect(late.getByLabel(/Your English Name/)).toHaveCount(0);
    await expect(kyle.locator('.room2-top .classroom-room-connection')).toHaveText('已連線');
    ann = watch(await (await context({})).newPage(), 'student-new-link');
    await ann.goto(link);
    await ann.getByLabel(/Your English Name/).fill('Ann');
    await ann.getByRole('button', { name: '進入教室' }).click();
    await expect(ann.locator('[data-room-waiting]')).toBeVisible();
  });

  await check('R5b', '老師讓 Ann 進入：她和 Kyle 在同一次上課；另一位 Cy 用連結申請、在等待', async () => {
    await roomCard().locator('[data-waiting-person="Ann"]').getByRole('button', { name: '讓他進入', exact: true }).click();
    await expect(roomCard().locator('[data-in-room-person="Ann"]')).toBeVisible();
    await expect(ann).toHaveURL(new RegExp(`${origin}/classroom/L-[0-9a-f]{32}$`));
    await ann.getByRole('button', { name: '進入教室' }).click();
    await expect(ann.locator('.room2-top .classroom-room-connection')).toHaveText('已連線');
    await expect(ann.locator('.room2-top .classroom-room-connection')).toHaveAttribute('data-room-moves', '0');
    const cy = watch(await (await context({})).newPage(), 'student-cy');
    await cy.goto(link);
    await cy.getByLabel(/Your English Name/).fill('Cy');
    await cy.getByRole('button', { name: '進入教室' }).click();
    await expect(cy.locator('[data-room-waiting]')).toBeVisible();
    await expect(roomCard().locator('[data-waiting-person="Cy"]')).toBeVisible();
  });

  // The user's decisions of 2026-11-24 (items 5 and 6): a room's settings and its lesson's extension,
  // from the owner's page.
  await check('R5c', '教室設定與延長：老師在「教室設定」改成一對一、2 人，卡片的說明跟著改；按「延長 30 分鐘」後，「最晚到」的時間往後 30 分鐘', async () => {
    const settings = roomCard().locator('[data-room-settings]');
    await settings.locator('summary').click();
    await settings.locator('select[name="form"]').selectOption('one_to_one');
    await settings.locator('input[name="capacity"]').fill('2');
    await settings.getByRole('button', { name: '儲存設定' }).click();
    // Round 18: the mark ends with the room's entry; this room was made for the owner's admission and
    // saving the form above keeps that entry.
    await expect(roomCard().locator('[data-room-settings-now]')).toHaveAttribute('data-room-settings-now', 'one_to_one:2:120:approval');
    await expect(roomCard().locator('[data-room-settings-now]')).toContainText('老師讓他進入・一對一・最多 2 人・每次上課 120 分鐘');
    // The page shows the time the zh-TW way (上午/下午 and a 12-hour clock, or 24 hours).
    const until = async () => {
      const text = await roomCard().getByText(/上課中，最晚到 /).innerText();
      const [, half, hours, minutes] = text.match(/最晚到 (上午|下午)?\s*(\d{1,2}):(\d{2})/);
      const h = Number(hours) % 12 + (half === "下午" ? 12 : half === "上午" ? 0 : Number(hours) >= 12 ? 12 : 0);
      return h * 60 + Number(minutes);
    };
    const before = await until();
    await roomCard().locator('[data-room-extend]').click();
    await expect.poll(async () => ((await until()) - before + 1440) % 1440).toBe(30);
    await shot(admin, 'r5c-settings-extended');
  });

  // P2 (2026-11-23): the fixed room's own words, not the one-to-one lesson's ("this personal link no
  // longer works, ask iHear for a new one"): the room's shared link keeps working. And the one who
  // stays moves to the room's new session (D-4) and is connected there: data-room-moves says the
  // page really moved, so 已連線 is the new session's, not the old one's (W1 on real Zoom, 11/23).
  await check('R6', '請出教室：老師按請出 Kyle，他的頁面離開教室，說「老師已請你離開這間教室」（不是一對一的「個人連結已失效」）；留下的 Ann 換到新的 Session 並重新連上', async () => {
    await roomCard().locator('[data-in-room-person="Kyle"]').getByRole('button', { name: '請出教室' }).click();
    await expect(roomCard().locator('[data-in-room-person="Kyle"]')).toHaveCount(0);
    await expect(kyle.getByText('老師已請你離開這間教室。如有問題，請聯絡老師。')).toBeVisible({ timeout: 45_000 });
    await expect(kyle.getByText(/個人連結已失效|索取新的連結/)).toHaveCount(0);
    await shot(kyle, 'r6-taken-out');
    const annState = ann.locator('.room2-top .classroom-room-connection');
    await expect(annState).toHaveAttribute('data-room-moves', '1', { timeout: 45_000 });
    await expect(annState).toHaveText('已連線');
    await expect(roomCard().locator('[data-in-room-person="Ann"]')).toBeVisible();
  });

  // Round 7 (2026-11-21): a room taken out of use and back (lib/classroom-fixed-rooms.ts setInUse).
  await check('R6b', '停用與重新啟用：上課中不能停用（先結束這次上課）；結束時教室裡的 Ann 看到「老師已結束這次上課」（不是「這堂課已經取消」）；停用後拿連結的人看到「這間教室目前停用」，等待中的申請結束；重新啟用後同一個連結可以申請，舊的申請不會回來', async () => {
    await roomCard().getByRole('button', { name: '停用這間教室' }).click();
    await expect(admin.getByText('這間教室正在上課：請先結束這次上課，再停用或刪除。')).toBeVisible();
    await expect(roomCard()).toHaveAttribute('data-room-in-use', 'yes');
    await roomCard().getByRole('button', { name: '結束這次上課' }).click();
    await expect(roomCard().getByRole('button', { name: '結束這次上課' })).toHaveCount(0);
    // P2 (2026-11-23): the lesson's end in the fixed room's own words.
    await expect(ann.getByText('老師已結束這次上課。下次上課時，請再打開同一個教室連結。')).toBeVisible({ timeout: 45_000 });
    await expect(ann.getByText('這堂課已經取消。')).toHaveCount(0);
    await shot(ann, 'r6b-lesson-ended');
    await roomCard().getByRole('button', { name: '停用這間教室' }).click();
    await expect(roomCard()).toHaveAttribute('data-room-in-use', 'no');
    await expect(roomCard().locator('[data-room-disabled]')).toBeVisible();
    await expect(roomCard().locator('[data-waiting-person]')).toHaveCount(0);
    const bea = watch(await (await context({})).newPage(), 'student-room-disabled');
    await bea.goto(link);
    await bea.getByLabel(/Your English Name/).fill('Bea');
    await bea.getByRole('button', { name: '進入教室' }).click();
    await expect(bea.locator('[data-room-problem]')).toHaveText('這間教室目前停用。請向老師確認。');
    await shot(admin, 'r6b-disabled');
    await roomCard().getByRole('button', { name: '重新啟用' }).click();
    await expect(roomCard()).toHaveAttribute('data-room-in-use', 'yes');
    await bea.getByRole('button', { name: '進入教室' }).click();
    await expect(bea.locator('[data-room-waiting]')).toBeVisible();
    // Only the new request waits: Cy's, closed by the disabling, does not come back (Ann was let in,
    // and her lesson ended).
    await expect(roomCard().locator('[data-waiting-person]')).toHaveCount(1);
    await expect(roomCard().locator('[data-waiting-person="Bea"]')).toBeVisible();
  });

  // Round 18 (the user's plan, 2026-11-26, points 2 and 3): a name and Join, and you are in.
  await check('R8', '直接進入的教室：輸入名字按「進入教室」就到教室頁並進入，老師不用讓他進入；同一個瀏覽器重開連結（新分頁）回到同一個人，不會變成 Dana B', async () => {
    await admin.goto(`${origin}/admin/classrooms/rooms`);
    await admin.locator('[data-room-direct-choice] input[type="checkbox"]').check();
    await admin.getByLabel('教室名稱（例如 Room 1）').fill('Room D');
    await admin.getByRole('button', { name: '建立教室' }).click();
    const shown = admin.locator('[data-room-link] code');
    await expect(shown).toContainText('/classroom/r/FR-');
    const direct = (await shown.innerText()).trim();
    await admin.getByRole('button', { name: '我已經記下連結' }).click();
    const card = admin.locator('[data-room="Room D"]');
    await expect(card.locator('[data-room-settings-now]')).toHaveAttribute('data-room-settings-now', /:direct$/);
    const dana = await context({});
    const first = watch(await dana.newPage(), 'student-dana');
    await first.goto(direct);
    await first.getByLabel(/Your English Name/).fill('Dana');
    await first.getByRole('button', { name: '進入教室' }).click();
    await expect(first).toHaveURL(new RegExp(`${origin}/classroom/L-[0-9a-f]{32}$`));
    await first.getByRole('button', { name: '進入教室' }).click();
    await expect(first.locator('.room2-top .classroom-room-connection')).toHaveText('已連線');
    // Shown by her name alone (no "Student" in a fixed room).
    await expect(first.locator('.room2-tile-name').filter({ hasText: 'Dana' }).locator('.room2-tile-role')).toHaveCount(0);
    await admin.reload();
    await expect(card.locator('[data-in-room-person]')).toHaveCount(1);
    await expect(card.locator('[data-waiting-person]')).toHaveCount(0);
    await shot(first, 'r8-direct-in');
    // The tab closed; the link opened again in the same browser: the same person, the same place.
    await first.close();
    const again = watch(await dana.newPage(), 'student-dana-again');
    await again.goto(direct);
    await expect(again).toHaveURL(new RegExp(`${origin}/classroom/L-[0-9a-f]{32}$`));
    await again.getByRole('button', { name: '進入教室' }).click();
    await expect(again.locator('.room2-top .classroom-room-connection')).toHaveText('已連線');
    await admin.reload();
    await expect(card.locator('[data-in-room-person]')).toHaveCount(1);
    await expect(card.locator('[data-in-room-person="Dana"]')).toBeVisible();
    // Round 18c (the user's point 17): the owner asks Zoom who is in the room now. This local site has the
    // synthetic stand-in, which cannot ask Zoom: the card says so (real Zoom: the online test site).
    await card.getByRole('button', { name: '問 Zoom：現在誰在教室裡' }).click();
    await expect(card.locator('[data-room-live]')).toHaveAttribute('data-room-live', 'unavailable');
    await expect(card.locator('[data-room-live]')).toContainText('這個網站的教室沒有連到 Zoom，無法查詢。');
    await again.close();
  });

  // 2026-11-29 (the teacher's choice: two links per room): the room's tutor link. Whoever comes in with
  // it is Zoom's host or a manager (their token says so; tests/classroom-fixed-rooms.test.mjs checks the
  // server), and on a computer the page offers them Zoom's whiteboard beside the room's own. A
  // student-link person never gets it, and no page in the room says 「小老師」 (the user's point 9). The
  // stand-in plays Zoom and each page's other people are a simulation, so someone else's open Zoom
  // board is played on Eve's page.
  await check('R9', '小老師連結（和學生連結一樣，貼在線上教室首頁的框也進得來）：用它進來的人在電腦上有「Zoom 白板」按鈕（手機只能看，所以沒有），學生連結進來的人沒有；Zoom 白板開著時教室白板先收起、關掉後回來；頁面沒有「小老師」字樣', async () => {
    await admin.goto(`${origin}/admin/classrooms/rooms`);
    await admin.locator('[data-room-direct-choice] input[type="checkbox"]').check();
    await admin.getByLabel('教室名稱（例如 Room 1）').fill('Room T');
    await admin.getByRole('button', { name: '建立教室' }).click();
    await expect(admin.locator('[data-room-tutor-link] code')).toContainText('/classroom/r/FR-');
    const studentLink = (await admin.locator('[data-room-link] code').innerText()).trim();
    const tutorLink = (await admin.locator('[data-room-tutor-link] code').innerText()).trim();
    await admin.getByRole('button', { name: '我已經記下連結' }).click();
    const enter = async (options, roomLink, name, { pasted = false } = {}) => {
      const page = watch(await (await context(options)).newPage(), `room-t-${name}`);
      if (pasted) {
        // 2026-12-02 (the user: 要確認小老師和學生都能此連結進去): the link pasted into the box on
        // /classroom leads to the room's door, which takes the key out of the address at once.
        await page.goto(`${origin}/classroom`);
        await page.getByLabel('貼上個人課程連結').fill(roomLink);
        await page.getByRole('button', { name: '前往教室' }).click();
        await expect(page).toHaveURL(new RegExp(`${origin}/classroom/r/FR-[0-9a-f]{32}$`));
      } else await page.goto(roomLink);
      await page.getByLabel(/Your English Name/).fill(name);
      await page.getByRole('button', { name: '進入教室' }).click();
      await expect(page).toHaveURL(new RegExp(`${origin}/classroom/L-[0-9a-f]{32}$`));
      await page.getByRole('button', { name: '進入教室' }).click();
      await expect(page.locator('.room2-top .classroom-room-connection')).toHaveText('已連線');
      return page;
    };
    const noTutorWord = async page => {
      expect(await page.locator('body').innerText()).not.toContain('小老師');
      await expect(page.locator('[aria-label*="小老師"], [data-tip*="小老師"], [title*="小老師"]')).toHaveCount(0);
    };
    const eve = await enter({}, studentLink, 'Eve', { pasted: true });
    const tina = await enter({}, tutorLink, 'Tina', { pasted: true });
    const zoomBoard = tina.locator('[data-tool="whiteboard"]');
    // The tutor-link person may open Zoom's board at once (Zoom's host or a manager); the student may not.
    await expect(zoomBoard).toBeEnabled();
    await expect(eve.locator('[data-tool="whiteboard"]')).toHaveCount(0);
    if (ROOM_BOARD_ON) {
      await expect(zoomBoard).toHaveAttribute('data-zoom-board-toggle', '');
      await expect(zoomBoard).toHaveAttribute('aria-label', '開啟 Zoom 白板');
      await expect(zoomBoard).toContainText('Zoom 白板');
      // The room's board begins closed (2026-11-29); Eve opens it for the room and both pages show it.
      for (const page of [tina, eve]) {
        await expect(page.locator('[data-room-board-toggle]')).toBeEnabled();
        await expect(page.locator('[data-room-board-stage]')).toHaveCount(0);
      }
      await eve.locator('[data-room-board-toggle]').click();
      for (const page of [tina, eve]) await expect(page.locator('[data-room-board-stage]')).toHaveCount(1);
      await expect(tina.locator('.classroom-vendor-stage')).toHaveAttribute('data-covered', '');
    }
    await noTutorWord(tina);
    await noTutorWord(eve);
    await shot(tina, 'r9-tutor-link-in-room');
    await zoomBoard.click();
    await expect(zoomBoard).toHaveAttribute('aria-pressed', 'true');
    // Under the pointer right after the click, the pressed button keeps a dark colour behind its white
    // words (2026-11-29: the hover's light colour had made them unreadable).
    const darkness = () => zoomBoard.evaluate(element => {
      const [r, g, b] = getComputedStyle(element).backgroundColor.match(/[\d.]+/g).slice(0, 3).map(Number)
        .map(value => value / 255).map(value => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    });
    await expect.poll(darkness).toBeLessThan(0.1);
    expect(await zoomBoard.evaluate(element => getComputedStyle(element).color)).toBe('rgb(255, 255, 255)');
    await expect(tina.locator('.room2')).toHaveAttribute('data-zoom-board', 'on');
    if (ROOM_BOARD_ON) {
      // Zoom's board has the stage; the room's own waits (its button says why) and comes back after.
      await expect(zoomBoard).toHaveAttribute('aria-label', '關閉 Zoom 白板');
      await expect(tina.locator('[data-room-board-toggle]')).toBeDisabled();
      await expect(tina.locator('[data-room-board-toggle]')).toHaveAttribute('aria-label', 'Zoom 白板開著時，這個白板先收起');
      await expect(tina.locator('[data-room-board-stage]')).toHaveCount(0);
      // Zoom's part of the stage is not covered while its board is open.
      await expect(tina.locator('.classroom-vendor-stage[data-covered]')).toHaveCount(0);
    }
    await shot(tina, 'r9-zoom-board-open');
    await zoomBoard.click();
    await expect(zoomBoard).toHaveAttribute('aria-pressed', 'false');
    await expect(tina.locator('.room2')).toHaveAttribute('data-zoom-board', 'off');
    if (ROOM_BOARD_ON) {
      await expect(tina.locator('[data-room-board-toggle]')).toBeEnabled();
      await expect(tina.locator('[data-room-board-stage]')).toHaveCount(1);
      // Someone else's Zoom board on the student's page (played): the same, and still no Zoom button.
      const panel = eve.locator('details.classroom-room-simulator');
      await panel.locator('summary').click();
      const play = name => panel.getByRole('button', { name, exact: true }).click();
      await play('對方開啟白板');
      await expect(eve.locator('.room2')).toHaveAttribute('data-zoom-board', 'on');
      await expect(eve.locator('[data-room-board-toggle]')).toBeDisabled();
      await expect(eve.locator('[data-room-board-stage]')).toHaveCount(0);
      await expect(eve.locator('[data-tool="whiteboard"]')).toHaveCount(0);
      await panel.locator('summary').click();
      await noTutorWord(eve);
      await shot(eve, 'r9-student-sees-zoom-board');
      await panel.locator('summary').click();
      await play('對方關閉白板');
      await expect(eve.locator('[data-room-board-toggle]')).toBeEnabled();
      await expect(eve.locator('[data-room-board-stage]')).toHaveCount(1);
      await panel.locator('summary').click();
      // A phone with the tutor link: Zoom's board is only to watch there, so no button; the room's own is.
      const phone = await enter({ userAgent: ANDROID_PHONE, viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true }, tutorLink, 'Tim');
      await expect(phone.locator('[data-room-board-toggle]')).toHaveCount(1);
      await expect(phone.locator('[data-tool="whiteboard"]')).toHaveCount(0);
      await noTutorWord(phone);
      await shot(phone, 'r9-tutor-link-phone');
      // 2026-12-09 (real Zoom, the sitting of 12/09: a phone saw nothing of a Zoom whiteboard a computer
      // had opened, and no word about it). The phone hears of that board (played here) and says so; the
      // room's own board waits, its button saying why, and both come back when that board closes.
      // The room's board is open (Eve opened it); a page that comes in later shows it once its person
      // presses (as before this change), so the phone presses first, and puts it away again at the end
      // on its own screen only, so the checks after this one see the phone as they did before.
      const phoneBoard = phone.locator('[data-room-board-toggle]');
      report.phoneBoardOnEntry = await phoneBoard.getAttribute('aria-label');
      console.log(`R9 the phone's room-board button on entry: ${report.phoneBoardOnEntry}`);
      await phoneBoard.click();
      await expect(phone.locator('[data-room-board-stage]')).toHaveCount(1);
      const phonePanel = phone.locator('details.classroom-room-simulator');
      const phonePlay = async name => {
        if (!(await phonePanel.evaluate(element => element.open))) await phonePanel.locator('summary').click();
        await phonePanel.getByRole('button', { name, exact: true }).click();
        await phonePanel.locator('summary').click();
      };
      await phonePlay('有人開了這台裝置看不到的 Zoom 白板');
      const unseen = phone.locator('[data-board-unseen]');
      await expect(unseen).toHaveText('有人開了 Zoom 白板，但這台裝置看不到 Zoom 白板（例如手機）。要看白板，請改用電腦，或請開白板的人改用「分享畫面」。');
      await expect(phone.locator('[data-room-board-toggle]')).toBeDisabled();
      await expect(phone.locator('[data-room-board-toggle]')).toHaveAttribute('aria-label', 'Zoom 白板開著時，這個白板先收起');
      await expect(phone.locator('[data-room-board-stage]')).toHaveCount(0);
      await noTutorWord(phone);
      await unseen.scrollIntoViewIfNeeded();
      await shot(phone, 'r9-phone-zoom-board-unseen');
      await phonePlay('那個 Zoom 白板已關閉');
      await expect(unseen).toHaveCount(0);
      await expect(phoneBoard).toBeEnabled();
      await expect(phone.locator('[data-room-board-stage]')).toHaveCount(1);
      await phone.locator('[data-room-board-hide-here]').click();
      await expect(phone.locator('[data-room-board-stage]')).toHaveCount(0);
      // 2026-12-06 (the user: 「先在本機做前兩項」; a teacher's tutors had a grey share item and no reason):
      // a phone's share item stays off and says why beneath its name, and the lesson's information says
      // which device and browser the page sees and that it cannot share.
      await expect(phone.locator('.room2-bar [data-tool="share"]')).toHaveCount(0);
      await phone.getByRole('button', { name: '更多', exact: true }).click();
      const phoneShare = phone.locator('#classroom-more [data-share-why="device"]');
      await expect(phoneShare).toBeDisabled();
      await expect(phoneShare.locator('.room2-menu-why')).toHaveText('這台裝置不能分享畫面；要展示教材請改用電腦。');
      await expect(phoneShare.locator('.room2-menu-why')).toBeVisible();
      const menuBox = await phone.locator('#classroom-more').boundingBox();
      expect(menuBox.x).toBeGreaterThanOrEqual(0);
      expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(412);
      await shot(phone, 'r9-tutor-link-phone-share-why');
      await phone.getByRole('menuitem', { name: '課堂資訊' }).click();
      const phoneFacts = phone.locator('[data-device-facts]');
      await expect(phoneFacts).toHaveAttribute('data-device-facts', 'phone');
      await expect(phoneFacts.locator('div').first().locator('dd')).toHaveText('手機・Chrome');
      await expect(phoneFacts.locator('[data-share-here] dd')).toHaveText('不行：這台裝置不能分享畫面；要展示教材請改用電腦。');
      // The facts sit below the recording card, so on a phone the panel scrolls to them first.
      await phoneFacts.scrollIntoViewIfNeeded();
      await shot(phone, 'r9-tutor-link-phone-lesson-info');
      await phone.close();
    }
    await eve.close();
    await tina.close();
  });

  // 2026-12-02 (the user: 「把一對一排課收起來」): this site does not switch them on (CLASSROOM_ONE_TO_ONE),
  // so they are put away: the overview is the fixed rooms' own, and /classroom shows everyone the box.
  await check('R10', '一對一排課收起來：教室總覽只有固定教室的課，沒有新增課程的表單和課程清單，也沒有「也顯示固定教室的課」；登入的擁有者打開線上教室首頁看到貼連結的框，不是「我的課程」', async () => {
    await admin.goto(`${origin}/admin/classrooms`);
    await expect(admin.locator('.classroom-card', { hasText: 'ROOM-' }).first()).toBeVisible();
    await expect(admin.locator('[data-overview-intro]')).toHaveAttribute('data-overview-intro', 'rooms');
    await expect(admin.locator('[data-overview-intro]')).toContainText('有錄影的課結束後，網站會自動把錄影存進 Google 雲端硬碟');
    await expect(admin.locator('[data-overview-intro]')).not.toContainText('請讓這一頁開著');
    await expect(admin.locator('[data-add-lesson], .classroom-add-panel, .classroom-lessons')).toHaveCount(0);
    await expect(admin.getByText('也顯示固定教室的課')).toHaveCount(0);
    await expect(admin.locator('[data-hidden-room-lessons]')).toHaveCount(0);
    await expect(admin.locator('[data-rooms-link]')).toBeVisible();
    await admin.goto(`${origin}/classroom`);
    await expect(admin.getByLabel('貼上個人課程連結')).toBeVisible();
    await expect(admin.locator('.classroom-mine')).toHaveCount(0);
    await shot(admin, 'r10-one-to-one-put-away');
  });

  // 2026-12-03 (the iHear teacher asked for a delete button).
  await check('R11', '刪除教室：按「刪除這間教室」並確認後，卡片從清單消失；這間的連結打開只看到「找不到這間教室」；同一個名稱可以再建立一間新的', async () => {
    await admin.goto(`${origin}/admin/classrooms/rooms`);
    await admin.getByLabel('教室名稱（例如 Room 1）').fill('Room Gone');
    await admin.getByRole('button', { name: '建立教室' }).click();
    const gone = (await admin.locator('[data-room-link] code').innerText()).trim();
    await admin.getByRole('button', { name: '我已經記下連結' }).click();
    const card = admin.locator('[data-room="Room Gone"]');
    await expect(card.locator('[data-room-delete]')).toBeEnabled();
    const asked = [];
    admin.once('dialog', dialog => asked.push(dialog.message()));
    await card.getByRole('button', { name: '刪除這間教室' }).click();
    await expect(card).toHaveCount(0);
    expect(asked.join('')).toContain('刪除「Room Gone」？');
    expect(asked.join('')).toContain('已經存進 Google 雲端硬碟的錄影不會被刪除');
    await admin.reload();
    await expect(admin.locator('[data-room="Room 1"]')).toBeVisible();
    await expect(admin.locator('[data-room="Room Gone"]')).toHaveCount(0);
    const visitor = watch(await (await context({})).newPage(), 'deleted-room visitor');
    openingDeleted = true;
    try {
      await visitor.goto(gone);
      await expect(visitor.getByText('找不到這間教室。請確認你用的是老師給你的完整連結。')).toBeVisible();
      await shot(visitor, 'r11-deleted-room-door');
    } finally {
      openingDeleted = false;
      await visitor.close();
    }
    await admin.getByLabel('教室名稱（例如 Room 1）').fill('Room Gone');
    await admin.getByRole('button', { name: '建立教室' }).click();
    const again = (await admin.locator('[data-room-link] code').innerText()).trim();
    expect(new URL(again).pathname).not.toBe(new URL(gone).pathname);
    await admin.getByRole('button', { name: '我已經記下連結' }).click();
    await expect(admin.locator('[data-room="Room Gone"]')).toHaveCount(1);
    await shot(admin, 'r11-deleted-and-made-again');
  });

  // 2026-12-03 (Room2's 2-hour recording waited for hours: the overview ticked only while it was in front,
  // and nothing else moves a recording to Drive). The server's answers are played here (a recording that
  // needs several ticks cannot be made slow enough on this computer): what is checked is the pages.
  await check('R12', '錄影還在存進 Google 雲端硬碟時：被別的視窗蓋住的「固定教室」頁照樣推進，一次沒搬完就馬上再推一次；頁面寫「還有 1 堂課的錄影還沒存進 Google 雲端硬碟」和「不用開著這一頁」；存完那行字就消失；被蓋住的總覽照樣推進，只是不重讀課程；錄影還在存的時候關掉頁面也不會先問（網站的排程每 5 分鐘自己存）', async () => {
    const page = await (await context({ email: owner })).newPage();
    page.on('console', message => { if (message.type() === 'error' && !expectedRefusal(message.text()) && !expectedDriveCardAnswer(message)) report.pageProblems.push(`owner-filing: ${message.text()}`); });
    page.on('pageerror', error => report.pageProblems.push(`owner-filing: ${error.message}`));
    const dialogs = [];
    page.on('dialog', dialog => { dialogs.push(dialog.type()); void dialog.dismiss(); });
    // A recording part-way through for three ticks, then still waiting (another page is moving it).
    const queue = [{ continued: 1, filingOpen: 1 }, { continued: 1, filingOpen: 1 }, { continued: 1, filingOpen: 1 }, { continued: 0, filingOpen: 1 }];
    let after = { continued: 0, filingOpen: 1 };
    const ticks = [];
    const reads = [];
    await page.route('**/api/admin/classrooms/tick', route => {
      ticks.push(Date.now());
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, ...(queue.shift() ?? after) }) });
    });
    page.on('request', request => { if (request.method() === 'GET' && new URL(request.url()).pathname === '/api/admin/classrooms') reads.push(Date.now()); });
    // Another window in front the whole time.
    await page.addInitScript(() => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }));
    const opened = Date.now();
    await page.goto(`${origin}/admin/classrooms/rooms`);
    await expect.poll(() => ticks.length).toBe(4);
    expect(ticks[3] - opened).toBeLessThan(10_000); // back to back, not one every 15 seconds
    const notice = page.locator('[data-filing-open]');
    await expect(notice).toHaveAttribute('data-filing-open', '1');
    await expect(notice).toContainText('還有 1 堂課的錄影還沒存進 Google 雲端硬碟');
    await expect(notice).toContainText('不用開著這一頁');
    await shot(page, 'r12-filing-open');
    // Filed: the next tick (every 15 seconds, also while hidden) says so and the line goes.
    after = { continued: 0, filingOpen: 0 };
    await expect(notice).toHaveCount(0, { timeout: 20_000 });
    // The overview, hidden too: it ticks on, and reads its lessons only once (on opening).
    const readsAtOpening = reads.length;
    await page.goto(`${origin}/admin/classrooms`);
    await expect(page.locator('[data-overview-intro]')).toContainText('不用開著這一頁');
    await expect.poll(() => reads.length).toBe(readsAtOpening + 1);
    const before = { ticks: ticks.length, reads: reads.length };
    await expect.poll(() => ticks.length - before.ticks, { timeout: 20_000 }).toBeGreaterThanOrEqual(1);
    expect(reads.length - before.reads).toBe(0);
    // 2026-12-04 (the database's scheduler files every 5 minutes): with a recording still on its way,
    // closing the page no longer asks first (the browser would ask only after the page was used once).
    after = { continued: 0, filingOpen: 1 };
    await expect(page.locator('[data-filing-open]')).toContainText('不用開著這一頁', { timeout: 20_000 });
    await page.locator('h1').click();
    await page.close({ runBeforeUnload: true });
    await expect.poll(() => page.isClosed()).toBe(true);
    expect(dialogs).toEqual([]);
  });

  // 2026-12-03 (the user: 「選英文(EN)，還是顯示中文」): the fixed rooms' page speaks the admin's language.
  await check('R13', '後台切到 EN：固定教室頁整頁是英文（標題、說明、建立教室、每間教室的卡片和按鈕、按下後的確認、錄影還在存的提醒），沒有中文；切到简是簡體；切回繁恢復原文', async () => {
    const page = await (await context({ email: owner })).newPage();
    page.on('console', message => { if (message.type() === 'error' && !expectedRefusal(message.text()) && !expectedDriveCardAnswer(message)) report.pageProblems.push(`owner-languages: ${message.text()}`); });
    page.on('pageerror', error => report.pageProblems.push(`owner-languages: ${error.message}`));
    const asked = [];
    page.on('dialog', dialog => { asked.push(dialog.message()); void dialog.dismiss(); });
    // A recording still on its way to Drive, so the page's notice shows too (played, as in R12).
    await page.route('**/api/admin/classrooms/tick', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, continued: 0, filingOpen: 1 }) }));
    await page.goto(`${origin}/admin/classrooms/rooms`);
    await expect(page.locator('h1')).toHaveText('固定教室');
    const language = name => page.locator('.admin-languages button', { hasText: name });
    const first = page.locator('article[data-room]').first();
    await expect(first).toBeVisible();
    await language('EN').click();
    await expect(page.locator('h1')).toHaveText('Fixed rooms');
    await expect(page.locator('[data-overview-link]')).toHaveText('← Classrooms');
    await expect(page.getByLabel('Room name (e.g. Room 1)')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create room' })).toBeVisible();
    await expect(page.locator('[data-filing-open]')).toContainText('1 lesson still has a recording on the way to Google Drive');
    await expect(first).toContainText('student link version');
    await expect(first.getByRole('button', { name: 'Replace link' })).toBeVisible();
    await expect(first.getByRole('button', { name: 'Delete this room' })).toBeVisible();
    await expect(first.locator('h3').first()).toHaveText('Waiting');
    // Nothing on the page in Chinese (rooms' and people's names are typed in English letters).
    expect(await page.locator('main').innerText()).not.toMatch(/[㐀-鿿]/);
    // The question before a change is in English too (dismissed: nothing changes).
    await first.getByRole('button', { name: 'Replace link' }).click();
    await expect.poll(() => asked.length).toBe(1);
    expect(asked[0]).toMatch(/^Replace the student link of “.+”\?/);
    await shot(page, 'r13-english');
    await language('简').click();
    await expect(page.locator('[data-overview-link]')).toHaveText('← 在线教室');
    await expect(first.getByRole('button', { name: '删除这间教室' })).toBeVisible();
    await language('繁').click();
    await expect(page.locator('[data-overview-link]')).toHaveText('← 線上教室');
    await expect(first.getByRole('button', { name: '刪除這間教室' })).toBeVisible();
    await expect(page.locator('[data-filing-open]')).toContainText('還有 1 堂課的錄影還沒存進 Google 雲端硬碟');
    await page.close();
  });

  await check('R7', '沒有對外請求，頁面沒有非預期的錯誤', async () => {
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
