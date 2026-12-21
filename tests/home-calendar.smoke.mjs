// The homepage calendar end to end: the built application behind the checked-in hosting
// headers, disposable local storage and test-only sessions. No production credentials, data
// or requests are used. HEADED=1 runs it in a visible browser, slowly.
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium, expect } from '@playwright/test';
import { localContext, noHorizontalOverflow, startAcademyServer } from './helpers/academy-smoke.mjs';

const secret = 'home-calendar-local-acceptance-only-not-production';
const owner = 'calendar-owner@example.test', outsider = 'signed-in-visitor@example.test';
const server = await startAcademyServer({ port: 3260, secret, owners: [owner], name: 'home-calendar' });
const { origin, directory } = server;
const api = `${origin}/api/home-calendar`;
const report = { startedAt: new Date().toISOString(), origin, productionVerified: false, checks: [], externalRequests: [], status: 'running' };
const headed = process.env.HEADED === '1';
let browser, failure;

async function check(name, action) {
  try { await action(); report.checks.push({ name, status: 'passed' }); console.log(`PASS ${name}`); }
  catch (error) { report.checks.push({ name, status: 'failed', error: error.message }); throw error; }
}
const shot = (page, name, options = {}) => page.screenshot({ path: path.join(directory, `${name}.png`), ...options });
const published = async () => (await fetch(api)).json();
const context = options => localContext(browser, origin, { external: report.externalRequests, locale: 'zh-TW', timezoneId: 'Asia/Taipei', ...options });
// The calendar shows US Eastern time first: its "today" and the dates entered here are Eastern dates.
const easternDate = offsetDays => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' })
  .format(new Date(Date.now() + offsetDays * 86_400_000));
const dayAfter = date => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const expectedRefusal = message => /Failed to load resource: the server responded with a status of (401|403|409)/.test(message);
const box = async (page, selector) => page.locator(selector).first().boundingBox();

async function home(page) {
  await page.goto(`${origin}/`);
  await expect(page.locator('[data-home-calendar] .home-calendar-grid')).toBeVisible();
}
async function adminPage(page) {
  await page.goto(`${origin}/admin/calendar`);
  await expect(page.locator('.admin-calendar h1')).toBeVisible();
  await expect(page.locator('.admin-page-head .admin-button.primary')).toBeEnabled();
}
async function fillEvent(page, values) {
  const form = page.locator('.admin-calendar-form');
  for (const [name, value] of Object.entries(values)) {
    if (name === 'allDay') await form.locator('[name="allDay"]').setChecked(value);
    else await form.locator(`[name="${name}"]`).fill(value);
  }
}

try {
  browser = await chromium.launch({ headless: !headed, slowMo: headed ? 350 : 0 });
  const visitorContext = await context();
  const visitor = await visitorContext.newPage();
  const consoleProblems = [];
  const watch = page => {
    page.on('console', message => { if (message.type() === 'error' && !expectedRefusal(message.text())) consoleProblems.push(message.text()); });
    page.on('pageerror', error => consoleProblems.push(error.message));
  };
  watch(visitor);

  await check('the calendar starts empty: version 1, no events, no editor identity', async () => {
    const initial = await published();
    expect(initial).toEqual({ config: { schemaVersion: 2, defaultTimeZone: 'America/New_York', events: [] }, recordVersion: 1, instants: {} });
  });

  await check('desktop (1440 px): the calendar sits to the right of the photo, empty, without admin controls', async () => {
    await visitor.setViewportSize({ width: 1440, height: 900 });
    await home(visitor);
    const photo = await box(visitor, '.hero-photo'), calendar = await box(visitor, '[data-home-calendar]');
    expect(calendar.x).toBeGreaterThanOrEqual(photo.x + photo.width - 1);
    expect(calendar.y).toBeLessThan(photo.y + photo.height);
    expect(calendar.y + calendar.height).toBeGreaterThan(photo.y);
    await expect(visitor.locator('[data-home-calendar] .home-calendar-title')).toHaveText('活動行事曆');
    await expect(visitor.locator('[data-home-calendar] .home-calendar-empty')).toHaveText('目前沒有活動。');
    await expect(visitor.locator(`[data-home-calendar] [data-date="${easternDate(0)}"]`)).toHaveAttribute('aria-current', 'date');
    const zone = visitor.locator('[data-home-calendar] [data-calendar-zone]');
    await expect(zone).toHaveValue('America/New_York');
    await expect(zone.locator('option:checked')).toHaveText('美東時間（ET）');
    await expect(zone.locator('option').first()).toHaveText('我的當地時間：台北時間');
    await expect(visitor.locator('.home-calendar-admin')).toHaveCount(0);
    expect(await noHorizontalOverflow(visitor)).toBe(true);
    await shot(visitor, '01-home-desktop-empty', { clip: { x: 0, y: 0, width: 1440, height: 760 } });
  });

  await check('visitors, signed-in non-administrators and cross-site requests cannot save', async () => {
    const body = { config: (await published()).config, expectedVersion: 1 };
    expect((await visitorContext.request.post(api, { headers: { Origin: origin }, data: body })).status()).toBe(401);
    const outsiderContext = await context({ email: outsider, secret });
    expect((await outsiderContext.request.post(api, { headers: { Origin: origin }, data: body })).status()).toBe(403);
    await outsiderContext.close();
    const ownerRequest = await context({ email: owner, secret });
    expect((await ownerRequest.request.post(api, { headers: { Origin: 'https://evil.example' }, data: body })).status()).toBe(403);
    await ownerRequest.close();
    expect((await published()).recordVersion).toBe(1);
  });

  const ownerContext = await context({ email: owner, secret });
  const admin = await ownerContext.newPage();
  watch(admin);
  const date = easternDate(3);

  await check('the owner adds an event in /admin/calendar; an invalid time is caught before saving', async () => {
    await admin.setViewportSize({ width: 1280, height: 900 });
    await adminPage(admin);
    await expect(admin.locator('.admin-empty')).toBeVisible();
    await shot(admin, '02-admin-empty');
    await admin.locator('.admin-page-head .admin-button.primary').click();
    await expect(admin.locator('.admin-calendar-form [name="timeZone"]')).toHaveValue('America/New_York');
    await expect(admin.locator('.admin-calendar-form [name="timeZone"] option:checked')).toHaveText('美東（紐約）');
    await fillEvent(admin, { title: '志工培訓說明會', date, startTime: '19:00', endTime: '18:00' });
    // 19:00 in New York is 08:00 the next day in Taipei (07:00 while New York is on daylight time).
    await expect(admin.locator('[data-calendar-elsewhere]')).toHaveText(/^開始時間換算：台灣（台北） \d+\/\d+（週.）0[78]:00$/);
    await admin.locator('.admin-calendar-form button[type="submit"]').click();
    await expect(admin.locator('.admin-calendar-problem')).toBeVisible();
    expect((await published()).recordVersion).toBe(1);
    await fillEvent(admin, { endTime: '20:30', description: '線上說明會，介紹志工培訓流程。\n歡迎家長一起參加。', linkUrl: 'https://example.org/join', linkLabel: '報名表單' });
    await shot(admin, '03-admin-form');
    await admin.locator('.admin-calendar-form button[type="submit"]').click();
    await expect(admin.locator('.admin-alert.success')).toBeVisible();
    await expect(admin.locator('[data-calendar-event] h3')).toHaveText('志工培訓說明會');
    const saved = await published();
    expect(saved.recordVersion).toBe(2);
    expect(saved.config.events).toEqual([expect.objectContaining({ title: '志工培訓說明會', date, startTime: '19:00', endTime: '20:30', timeZone: 'America/New_York', link: { url: 'https://example.org/join', label: '報名表單' } })]);
    expect(Object.keys(saved.instants)).toEqual([saved.config.events[0].id]);
    await expect(admin.locator('[data-calendar-event] .admin-calendar-when')).toContainText('19:00–20:30 美東（紐約）');
    await expect(admin.locator('[data-calendar-event] .admin-calendar-elsewhere')).toContainText('台灣（台北）');
    await shot(admin, '04-admin-saved');
  });

  await check('the homepage shows the saved event in US Eastern time, the visitor\'s own time below it, and a dot on its day', async () => {
    await home(visitor);
    const item = visitor.locator('[data-home-calendar] [data-calendar-event]');
    await expect(item.locator('h3')).toHaveText('志工培訓說明會');
    await expect(item.locator('.home-calendar-event-when')).toContainText('19:00–20:30 美東時間');
    await expect(item.locator('.home-calendar-event-local')).toHaveText(/^你的當地時間：.*0[78]:00–0[89]:30（GMT\+8）$/);
    await expect(item.locator('a')).toHaveAttribute('href', 'https://example.org/join');
    await expect(item.locator('a')).toHaveAttribute('rel', 'noopener noreferrer');
    if (date.slice(0, 7) === easternDate(0).slice(0, 7)) await expect(visitor.locator(`[data-date="${date}"]`)).toHaveClass(/has-events/);
    await shot(visitor, '05-home-desktop-event', { clip: { x: 0, y: 0, width: 1440, height: 760 } });
  });

  await check('the visitor chooses a time zone: the event moves to its day and time there, and the choice is remembered', async () => {
    await home(visitor);
    const zone = visitor.locator('[data-home-calendar] [data-calendar-zone]');
    const item = visitor.locator('[data-home-calendar] [data-calendar-event]');
    const next = dayAfter(date);
    await zone.selectOption('Asia/Taipei');
    await expect(zone).toBeFocused();
    await expect(item.locator('.home-calendar-event-when')).toContainText(/0[78]:00–0[89]:30 台北時間/);
    // The device is in Taipei, so its own time would only repeat the line above.
    await expect(item.locator('.home-calendar-event-local')).toHaveCount(0);
    const sameMonth = await visitor.locator(`[data-home-calendar] [data-date="${next}"]:not(.is-outside)`).count();
    if (sameMonth) {
      await expect(visitor.locator(`[data-home-calendar] [data-date="${next}"]`)).toHaveClass(/has-events/);
      if (date.slice(0, 7) === next.slice(0, 7)) await expect(visitor.locator(`[data-home-calendar] [data-date="${date}"]`)).not.toHaveClass(/has-events/);
    }
    await shot(visitor, '05b-home-desktop-taipei', { clip: { x: 0, y: 0, width: 1440, height: 760 } });
    await zone.selectOption('local');
    await expect(item.locator('.home-calendar-event-when')).toContainText(/0[78]:00–0[89]:30 台北時間/);
    await visitor.reload();
    await expect(visitor.locator('[data-home-calendar] .home-calendar-grid')).toBeVisible();
    await expect(zone).toHaveValue('local');
    // The full calendar page uses the same choice.
    await visitor.goto(`${origin}/events?view=agenda`);
    await expect(visitor.locator('[data-home-calendar-page] [data-calendar-zone]')).toHaveValue('local');
    await expect(visitor.locator('.home-calendar-agenda-item .home-calendar-event-when')).toContainText('台北時間');
    await visitor.locator('[data-home-calendar-page] [data-calendar-zone]').selectOption('America/New_York');
    await expect(visitor.locator('.home-calendar-agenda-item .home-calendar-event-when')).toHaveText('19:00–20:30 美東時間');
    await home(visitor);
    await expect(zone).toHaveValue('America/New_York');
  });

  await check('a visitor in Los Angeles sees Eastern time and the local time; in New York only Eastern time; English labels follow the language switch', async () => {
    const usContext = await context({ locale: 'en-US', timezoneId: 'America/Los_Angeles' });
    const us = await usContext.newPage();
    watch(us);
    await us.setViewportSize({ width: 1440, height: 900 });
    await home(us);
    await expect(us.locator('[data-home-calendar] .home-calendar-title')).toHaveText('Event calendar');
    await expect(us.locator('[data-home-calendar] .home-calendar-event-when')).toContainText('19:00–20:30 ET');
    const zone = us.locator('[data-home-calendar] [data-calendar-zone]');
    await expect(us.locator('[data-home-calendar] .home-calendar-zone span')).toHaveText('Time zone');
    await expect(zone.locator('option:checked')).toHaveText('Eastern Time (ET)');
    await expect(zone.locator('option').first()).toHaveText('My time zone: Pacific Time (PT)');
    const local = us.locator('[data-home-calendar] .home-calendar-event-local');
    await expect(local).toContainText('Your time:');
    await expect(local).toContainText(/16:00–17:30 \(P[SD]T\)$/);
    await us.locator('#langSwitch button[data-lang="zhTW"]').click();
    await expect(us.locator('[data-home-calendar] .home-calendar-title')).toHaveText('活動行事曆');
    await expect(local).toContainText(/^你的當地時間：.*（P[SD]T）$/);
    await expect(zone.locator('option:checked')).toHaveText('美東時間（ET）');
    await shot(us, '06-home-los-angeles', { clip: { x: 0, y: 0, width: 1440, height: 760 } });
    await usContext.close();
    const easternContext = await context({ locale: 'en-US', timezoneId: 'America/New_York' });
    const eastern = await easternContext.newPage();
    watch(eastern);
    await home(eastern);
    await expect(eastern.locator('[data-home-calendar] .home-calendar-event-when')).toContainText('19:00–20:30 ET');
    await expect(eastern.locator('[data-home-calendar] .home-calendar-event-local')).toHaveCount(0);
    await easternContext.close();
  });

  await check('an administrator sees "✎ 管理行事曆" on the homepage', async () => {
    const page = await ownerContext.newPage();
    watch(page);
    await home(page);
    await expect(page.locator('.home-calendar-admin')).toHaveAttribute('href', '/admin/calendar');
    await page.close();
  });

  await check('selecting a day lists only that day; an empty day says so', async () => {
    await home(visitor);
    const other = easternDate(1);
    if (other.slice(0, 7) === easternDate(0).slice(0, 7)) {
      await visitor.locator(`[data-date="${other}"]`).click();
      await expect(visitor.locator('[data-home-calendar] .home-calendar-empty')).toHaveText('這天沒有活動。');
      await visitor.locator(`[data-date="${other}"]`).click();
    }
    await visitor.locator('.home-calendar-nav button').last().click();
    await expect(visitor.locator('.home-calendar-today')).toBeVisible();
    await visitor.locator('.home-calendar-today').click();
    await expect(visitor.locator('.home-calendar-today')).toHaveCount(0);
  });

  await check('a save from a stale page is refused with a conflict and changes nothing', async () => {
    const stale = await ownerContext.newPage();
    watch(stale);
    await adminPage(stale);
    await admin.locator('[data-calendar-event] .admin-actions .admin-button').first().click();
    await fillEvent(admin, { title: '志工培訓說明會（更新）' });
    await admin.locator('.admin-calendar-form button[type="submit"]').click();
    await expect(admin.locator('.admin-alert.success')).toBeVisible();
    expect((await published()).recordVersion).toBe(3);
    await stale.locator('.admin-page-head .admin-button.primary').click();
    await fillEvent(stale, { title: '另一個活動', date, allDay: true });
    await stale.locator('.admin-calendar-form button[type="submit"]').click();
    await expect(stale.locator('.admin-alert[role="alert"]')).toContainText('其他管理員剛更新了行事曆');
    expect((await published()).recordVersion).toBe(3);
    await stale.close();
    await home(visitor);
    await expect(visitor.locator('[data-calendar-event] h3')).toHaveText('志工培訓說明會（更新）');
  });

  await check('medium (1100 px) and phone (390 px) layouts: the calendar moves below the photo, no sideways scrolling', async () => {
    await visitor.setViewportSize({ width: 1100, height: 900 });
    await home(visitor);
    let photo = await box(visitor, '.hero-photo'), calendar = await box(visitor, '[data-home-calendar]');
    expect(calendar.y).toBeGreaterThanOrEqual(photo.y + photo.height - 1);
    expect(await noHorizontalOverflow(visitor)).toBe(true);
    await visitor.locator('[data-home-calendar]').screenshot({ path: path.join(directory, '07-home-medium-calendar.png') });
    await visitor.setViewportSize({ width: 390, height: 844 });
    await home(visitor);
    photo = await box(visitor, '.hero-photo'); calendar = await box(visitor, '[data-home-calendar]');
    expect(calendar.y).toBeGreaterThanOrEqual(photo.y + photo.height - 1);
    expect(calendar.width).toBeLessThanOrEqual(390);
    expect(await noHorizontalOverflow(visitor)).toBe(true);
    await visitor.locator('[data-home-calendar]').scrollIntoViewIfNeeded();
    await visitor.locator('[data-home-calendar]').screenshot({ path: path.join(directory, '08-home-phone-calendar.png') });
    await admin.setViewportSize({ width: 390, height: 844 });
    await adminPage(admin);
    expect(await noHorizontalOverflow(admin)).toBe(true);
    await shot(admin, '09-admin-phone', { fullPage: true });
    await admin.setViewportSize({ width: 1280, height: 900 });
  });

  await check('the owner deletes the event after confirming; the homepage is empty again', async () => {
    await adminPage(admin);
    await admin.locator('[data-calendar-event] .admin-actions .admin-button').nth(1).click();
    await expect(admin.locator('.admin-calendar-confirm')).toBeVisible();
    await shot(admin, '10-admin-confirm-delete');
    await admin.locator('.admin-calendar-confirm .admin-button.danger').click();
    await expect(admin.locator('.admin-empty')).toBeVisible();
    expect(await published()).toMatchObject({ recordVersion: 4, config: { events: [] } });
    await visitor.setViewportSize({ width: 1440, height: 900 });
    await home(visitor);
    await expect(visitor.locator('[data-home-calendar] .home-calendar-empty')).toHaveText('目前沒有活動。');
  });

  await check('the audit log recorded created, updated and deleted; no browser errors; no outside requests', async () => {
    const { readFile } = await import('node:fs/promises');
    const stored = JSON.parse(await readFile(path.join(directory, 'home-calendar.json'), 'utf8'));
    expect(stored.activity.map(entry => entry.changedFields[0].split('.').pop())).toEqual(['created', 'updated', 'deleted']);
    expect(stored.activity.every(entry => entry.actorEmail === owner && entry.entityType === 'calendar')).toBe(true);
    // The homepage's existing video section requests YouTube thumbnails (i.ytimg.com); this test
    // blocks every outside request, so the browser logs each blocked one as ERR_FAILED. The
    // calendar itself must cause no outside request and no other error.
    const outside = new Set(report.externalRequests.map(url => new URL(url).host));
    expect([...outside].filter(host => host !== 'i.ytimg.com')).toEqual([]);
    const blocked = consoleProblems.filter(message => message === 'Failed to load resource: net::ERR_FAILED');
    expect(blocked.length).toBeLessThanOrEqual(report.externalRequests.length);
    expect(consoleProblems.filter(message => message !== 'Failed to load resource: net::ERR_FAILED')).toEqual([]);
  });
  report.status = 'passed';
} catch (error) {
  failure = error;
  report.status = 'failed';
} finally {
  report.finishedAt = new Date().toISOString();
  report.screenshots = directory;
  await writeFile(path.join(directory, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  server.child.kill();
}
console.log(`${report.status.toUpperCase()}: ${report.checks.filter(item => item.status === 'passed').length}/${report.checks.length} checks; evidence in ${directory}`);
if (failure) { console.error(failure); process.exitCode = 1; }
