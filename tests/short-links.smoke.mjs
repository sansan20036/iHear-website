// Short links end to end (2026-12-10): the built application behind the checked-in hosting headers,
// disposable local storage and test-only sessions. The owner manages /admin/links in the browser;
// visitors get forwards, pages of links and 404s; the site's own routes are unchanged. No
// production credentials, data or requests are used. HEADED=1 runs it in a visible browser, slowly.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium, expect } from '@playwright/test';
import { localContext, noHorizontalOverflow, startAcademyServer } from './helpers/academy-smoke.mjs';

const REFLECTION = 'https://script.google.com/macros/s/AKfycbzB2jrVcUq8sMGL2YQtCZn5iO780tAPCsOZM-g4R9t4_mdPXzXV4MQSBad5zeoYR3nh/exec';
const secret = 'short-links-local-acceptance-only-not-production';
const owner = 'links-owner@example.test', outsider = 'signed-in-visitor@example.test';
const server = await startAcademyServer({ port: 3270, secret, owners: [owner], name: 'short-links' });
const { origin, directory } = server;
const api = `${origin}/api/short-links`;
const report = { startedAt: new Date().toISOString(), origin, productionVerified: false, checks: [], externalRequests: [], status: 'running' };
const headed = process.env.HEADED === '1';
let browser, failure;

async function check(name, action) {
  try { await action(); report.checks.push({ name, status: 'passed' }); console.log(`PASS ${name}`); }
  catch (error) { report.checks.push({ name, status: 'failed', error: error.message }); throw error; }
}
const shot = (page, name, options = {}) => page.screenshot({ path: path.join(directory, `${name}.png`), ...options });
const visit = (pathname, headers = {}) => fetch(`${origin}${pathname}`, { redirect: 'manual', headers });
const stored = async () => JSON.parse(await readFile(path.join(directory, 'short-links.json'), 'utf8'));
const context = options => localContext(browser, origin, { external: report.externalRequests, locale: 'zh-TW', timezoneId: 'Asia/Taipei', ...options });
const expectedRefusal = message => /Failed to load resource: the server responded with a status of (401|403|404|409)/.test(message);

async function adminPage(page) {
  await page.goto(`${origin}/admin/links`);
  await expect(page.locator('.admin-links h1')).toHaveText('短網址與連結集合');
  await expect(page.locator('.admin-page-head .admin-button.primary')).toBeEnabled();
}
async function fill(form, values) {
  for (const [name, value] of Object.entries(values)) {
    const field = form.locator(`[name="${name}"]`);
    if (name === 'mode') await form.locator(`[name="mode"][value="${value}"]`).check();
    else if (name === 'kind') await field.selectOption(value);
    else if (typeof value === 'boolean') await field.setChecked(value);
    else await field.fill(value);
  }
}
async function addEntry(page, values) {
  await page.locator('.admin-page-head .admin-button.primary').click();
  const form = page.locator('[data-short-links-form="entry"]');
  await fill(form, values);
  await form.locator('button[type="submit"]').click();
  return form;
}
async function addLink(page, entry, values) {
  await page.locator(`[data-short-link-entry="${entry}"] .admin-links-children > .admin-button`).click();
  const form = page.locator('[data-short-links-form="link"]');
  await fill(form, values);
  await form.locator('button[type="submit"]').click();
  await expect(page.locator('.admin-alert.success')).toBeVisible();
}

try {
  browser = await chromium.launch({ headless: !headed, slowMo: headed ? 300 : 0 });
  const consoleProblems = [];
  const watch = page => {
    page.on('console', message => { if (message.type() === 'error' && !expectedRefusal(message.text())) consoleProblems.push(message.text()); });
    page.on('pageerror', error => consoleProblems.push(error.message));
  };

  await check('before anything is saved: /reflection forwards (307, not cached) to the tutors\' form, in any case, with the query passed on', async () => {
    for (const pathname of ['/reflection', '/Reflection', '/reflection/']) {
      const response = await visit(pathname);
      if (pathname.endsWith('/')) {
        // Next.js first removes the trailing slash (308), then the short link answers.
        expect(response.status).toBe(308);
        expect(response.headers.get('location')).toBe('/reflection');
        continue;
      }
      expect(response.status).toBe(307);
      expect(response.headers.get('location')).toBe(REFLECTION);
      expect(response.headers.get('cache-control')).toBe('private, no-store, max-age=0');
    }
    expect((await visit('/reflection?from=line')).headers.get('location')).toBe(`${REFLECTION}?from=line`);
  });

  await check('the site\'s own routes are unchanged; unknown names and three levels are 404', async () => {
    const expectations = [
      ['/about', 200], ['/programs', 200], ['/academy', 200], ['/team', 200], ['/favicon.ico', 200], ['/robots.txt', 200],
      ['/sitemap.xml', 200], ['/assets/site.css', 200], ['/about.html', 308], ['/index.html', 308], ['/team.html', 200],
      ['/nothing-here', 404], ['/nothing/here', 404], ['/a/b/c', 404], ['/about/x', 404], ['/admin-x', 404], ['/.env', 404], ['/wp-login.php', 404],
    ];
    for (const [pathname, status] of expectations) expect([pathname, (await visit(pathname)).status]).toEqual([pathname, status]);
    expect((await visit('/about.html')).headers.get('location')).toBe('/about');
    // An unknown two-level address still shows the site's own "page not found" (app/not-found.tsx);
    // an unknown one-level name still answers the plain 404 it always did.
    for (const pathname of ['/nothing/here', '/about/x']) expect(await (await visit(pathname)).text()).toContain('Page not found');
    expect(await (await visit('/nothing-here')).text()).toBe('Not found');
    // The health check answers itself (503 here: this test server has no database on purpose).
    const health = await visit('/api/health');
    expect([200, 503]).toContain(health.status);
    expect(health.headers.get('content-type')).toContain('application/json');
    const admin = await visit('/admin');
    expect(admin.status).not.toBe(404);
    expect(admin.headers.get('location') ?? '').not.toMatch(/^https:\/\/(?!localhost)/);
  });

  await check('visitors, signed-in non-administrators and cross-site requests can neither read nor save the links', async () => {
    const visitorContext = await context();
    expect((await visitorContext.request.get(api)).status()).toBe(401);
    const body = { config: { schemaVersion: 1, entries: [] }, expectedVersion: 1 };
    expect((await visitorContext.request.post(api, { headers: { Origin: origin }, data: body })).status()).toBe(401);
    await visitorContext.close();
    const outsiderContext = await context({ email: outsider, secret });
    expect((await outsiderContext.request.get(api)).status()).toBe(403);
    expect((await outsiderContext.request.post(api, { headers: { Origin: origin }, data: body })).status()).toBe(403);
    await outsiderContext.close();
    const ownerRequest = await context({ email: owner, secret });
    expect((await ownerRequest.request.post(api, { headers: { Origin: 'https://evil.example' }, data: body })).status()).toBe(403);
    expect(await (await ownerRequest.request.get(api)).json()).toMatchObject({ recordVersion: 1, config: { entries: [{ slug: 'reflection', target: REFLECTION }] } });
    await ownerRequest.close();
    expect((await visit('/reflection')).status).toBe(307);
  });

  const ownerContext = await context({ email: owner, secret });
  const admin = await ownerContext.newPage();
  watch(admin);

  await check('the owner sees /reflection in /admin/links (and the menu item); reserved names, loops and http:// are caught before saving', async () => {
    await admin.setViewportSize({ width: 1280, height: 900 });
    await adminPage(admin);
    await expect(admin.locator('.admin-sidebar nav button', { hasText: '短網址' })).toHaveClass(/active/);
    const reflection = admin.locator('[data-short-link-entry="reflection"]');
    await expect(reflection.locator('.admin-links-address')).toHaveText('localhost:3270/reflection');
    await expect(reflection.locator('.admin-links-target')).toContainText(REFLECTION);
    await shot(admin, '01-admin-reflection');
    const form = await addEntry(admin, { slug: 'Admin', target: 'https://example.org/form' });
    await expect(form.locator('.admin-calendar-problem')).toHaveText('這個名稱是網站既有的頁面，請換一個。');
    await fill(form, { slug: 'loop-a', target: 'https://ihearus.org/loop-a' });
    await form.locator('button[type="submit"]').click();
    await expect(form.locator('.admin-calendar-problem')).toHaveText('這個網址會繞回自己，形成循環轉址。');
    await fill(form, { target: 'http://example.org/form' });
    await form.locator('button[type="submit"]').click();
    await expect(form.locator('.admin-calendar-problem')).toHaveText('只能使用 https:// 開頭的網址。');
    await shot(admin, '02-admin-problem');
    expect((await stored().catch(() => ({ record: { recordVersion: 1 } }))).record.recordVersion).toBe(1);
    await form.locator('.admin-button.secondary').click();
  });

  await check('a forward: saved from the form, answered at once with 307 to its address', async () => {
    await addEntry(admin, { slug: 'Signup', target: 'https://docs.google.com/forms/d/e/abc/viewform?usp=pp_url&entry.1=Hello%20World' });
    await expect(admin.locator('.admin-alert.success')).toHaveText('已儲存，幾秒內生效。');
    await expect(admin.locator('[data-short-link-entry="signup"]')).toBeVisible();
    const response = await visit('/signup?src=class');
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('https://docs.google.com/forms/d/e/abc/viewform?usp=pp_url&entry.1=Hello%20World&src=class');
  });

  await check('a page of links with four links: only enabled and listed ones are shown; second-level names forward', async () => {
    const form = await addEntry(admin, { slug: 'class-a', mode: 'collection', title: '週六 A 班 <課程資料>', description: '每週作業與影片都在這裡。\n有問題請問老師。' });
    await expect(admin.locator('.admin-alert.success')).toBeVisible();
    await expect(form).toHaveCount(0);
    await addLink(admin, 'class-a', { slug: 'week-1', kind: 'homework', title: '第一週作業', target: 'https://example.org/hw1', description: '週五前繳交' });
    await addLink(admin, 'class-a', { slug: 'video', kind: 'video', title: '課程影片', target: 'https://www.youtube.com/watch?v=abc' });
    await addLink(admin, 'class-a', { slug: 'hidden', kind: 'form', title: '老師專用表單', target: 'https://example.org/teachers', listed: false });
    await addLink(admin, 'class-a', { slug: 'off', kind: 'document', title: '舊講義', target: 'https://example.org/old', enabled: false });
    await expect(admin.locator('[data-short-link-entry="class-a"] [data-short-link-child]')).toHaveCount(4);
    await shot(admin, '03-admin-collection', { fullPage: true });
    for (const [pathname, status, location] of [
      ['/class-a/week-1', 307, 'https://example.org/hw1'], ['/class-a/WEEK-1', 307, 'https://example.org/hw1'],
      ['/class-a/hidden', 307, 'https://example.org/teachers'], ['/class-a/off', 404, null], ['/class-a/missing', 404, null],
    ]) {
      const response = await visit(pathname);
      expect([pathname, response.status, response.headers.get('location')]).toEqual([pathname, status, location]);
      if (status === 307) expect(response.headers.get('cache-control')).toMatch(/no-store/);
      else expect(await response.text()).toContain('Page not found');
    }
    expect((await visit('/class-a/week-1?from=line')).headers.get('location')).toBe('https://example.org/hw1?from=line');
    // An encoded name is decoded once, as the loop check does: never twice, and %2F is never a slash.
    for (const pathname of ['/%2573ignup', '/signup%2F', '/signup%2Fx', '/class-a%2Fweek-1', '/class-a/%2577eek-1', '/class-a/week-1%2F']) {
      const response = await visit(pathname);
      expect([pathname, response.status, response.headers.get('location')]).toEqual([pathname, 404, null]);
    }
  });

  const visitorContext = await context();
  const visitor = await visitorContext.newPage();
  watch(visitor);

  await check('visitors see the page in their language, escaped, without the hidden or switched-off links, and not indexed', async () => {
    await visitor.setViewportSize({ width: 1280, height: 900 });
    const response = await visitor.goto(`${origin}/class-a`);
    expect(response.status()).toBe(200);
    expect(response.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
    await expect(visitor.locator('h1')).toHaveText('週六 A 班 <課程資料>');
    await expect(visitor.locator('.intro')).toHaveText('每週作業與影片都在這裡。\n有問題請問老師。');
    await expect(visitor.locator('li')).toHaveCount(2);
    await expect(visitor.locator('li .title')).toHaveText(['第一週作業', '課程影片']);
    await expect(visitor.locator('li .kind')).toHaveText(['作業', '影片']);
    await expect(visitor.locator('li a').first()).toHaveAttribute('href', 'https://example.org/hw1');
    await expect(visitor.locator('li a').first()).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(visitor.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex');
    expect(await visitor.content()).not.toContain('example.org/teachers');
    await shot(visitor, '04-collection-zh-hant');
    await visitor.locator('.langs a', { hasText: 'English' }).click();
    await expect(visitor.locator('html')).toHaveAttribute('lang', 'en');
    await expect(visitor.locator('li .kind')).toHaveText(['Assignment', 'Video']);
    await visitor.locator('.langs a', { hasText: '简体中文' }).click();
    await expect(visitor.locator('li .kind')).toHaveText(['作业', '视频']);
    await visitor.setViewportSize({ width: 390, height: 844 });
    await visitor.goto(`${origin}/class-a`);
    expect(await noHorizontalOverflow(visitor)).toBe(true);
    await shot(visitor, '05-collection-phone', { fullPage: true });
  });

  await check('reordering a link changes the page; switching a link off removes it from the page and its address', async () => {
    const video = admin.locator('[data-short-link-child="video"]');
    await video.locator('.admin-button', { hasText: '上移' }).click();
    await expect(admin.locator('.admin-alert.success')).toHaveText('已調整順序。');
    await visitor.setViewportSize({ width: 1280, height: 900 });
    await visitor.goto(`${origin}/class-a`);
    await expect(visitor.locator('li .title')).toHaveText(['課程影片', '第一週作業']);
    await admin.locator('[data-short-link-child="video"] .admin-button', { hasText: '修改' }).click();
    const form = admin.locator('[data-short-links-form="link"]');
    await fill(form, { enabled: false });
    await form.locator('button[type="submit"]').click();
    await expect(admin.locator('.admin-alert.success')).toBeVisible();
    await visitor.reload();
    await expect(visitor.locator('li .title')).toHaveText(['第一週作業']);
    expect((await visit('/class-a/video')).status).toBe(404);
  });

  await check('renaming warns first; after saving, the old address is 404 and the new one forwards', async () => {
    await admin.locator('[data-short-link-entry="signup"] .admin-button', { hasText: '修改' }).first().click();
    const form = admin.locator('[data-short-links-form="entry"]');
    await fill(form, { slug: 'sign-up' });
    await expect(form.locator('.admin-links-warning')).toHaveText('改名後，舊的網址會立即失效。');
    await form.locator('button[type="submit"]').click();
    await expect(admin.locator('.admin-alert.success')).toBeVisible();
    expect((await visit('/signup')).status).toBe(404);
    expect((await visit('/sign-up')).status).toBe(307);
  });

  await check('a save from a stale page is refused with a conflict and changes nothing', async () => {
    const stale = await ownerContext.newPage();
    watch(stale);
    await adminPage(stale);
    await addEntry(admin, { slug: 'newer', target: 'https://example.org/newer' });
    await expect(admin.locator('.admin-alert.success')).toBeVisible();
    const version = (await stored()).record.recordVersion;
    await addEntry(stale, { slug: 'older', target: 'https://example.org/older' });
    await expect(stale.locator('.admin-alert[role="alert"]')).toContainText('其他管理員剛更新了短網址');
    expect((await stored()).record.recordVersion).toBe(version);
    expect((await visit('/older')).status).toBe(404);
    await stale.close();
  });

  await check('/reflection can be edited like any other short link and still forwards', async () => {
    await admin.locator('[data-short-link-entry="reflection"] .admin-button', { hasText: '修改' }).first().click();
    const form = admin.locator('[data-short-links-form="entry"]');
    await fill(form, { title: '小老師課後反思表' });
    await form.locator('button[type="submit"]').click();
    await expect(admin.locator('.admin-alert.success')).toBeVisible();
    const response = await visit('/reflection');
    expect([response.status, response.headers.get('location')]).toEqual([307, REFLECTION]);
  });

  await check('phone (390 px): the admin page has no sideways scrolling', async () => {
    await admin.setViewportSize({ width: 390, height: 844 });
    await adminPage(admin);
    expect(await noHorizontalOverflow(admin)).toBe(true);
    await shot(admin, '06-admin-phone', { fullPage: true });
    await admin.setViewportSize({ width: 1280, height: 900 });
  });

  await check('deleting a page of links after confirming removes it and all its addresses', async () => {
    await adminPage(admin);
    await admin.locator('[data-short-link-entry="class-a"] > .admin-actions .admin-button', { hasText: '刪除' }).click();
    await expect(admin.locator('[data-short-link-entry="class-a"] .admin-calendar-confirm')).toContainText('確定要刪除 localhost:3270/class-a 和它的所有子連結嗎？');
    await shot(admin, '07-admin-confirm-delete');
    await admin.locator('[data-short-link-entry="class-a"] .admin-calendar-confirm .admin-button.danger').click();
    await expect(admin.locator('.admin-alert.success')).toHaveText('已刪除。');
    await expect(admin.locator('[data-short-link-entry="class-a"]')).toHaveCount(0);
    for (const pathname of ['/class-a', '/class-a/week-1', '/class-a/hidden']) expect([pathname, (await visit(pathname)).status]).toEqual([pathname, 404]);
  });

  await check('the audit log names every change by the owner; no browser errors; no outside requests', async () => {
    const { activity, record } = await stored();
    expect(activity.every(item => item.actorEmail === owner && item.entityType === 'short_link' && item.action === 'short_links.updated')).toBe(true);
    expect(activity.map(item => item.changedFields).flat()).toEqual(expect.arrayContaining([
      'signup.created', 'class-a.created', 'class-a/week-1.created', 'class-a/video.updated', 'signup>sign-up.updated', 'newer.created', 'reflection.updated', 'class-a.deleted',
    ]));
    expect(activity.at(-1).entityVersion).toBe(record.recordVersion);
    expect(report.externalRequests).toEqual([]);
    expect(consoleProblems).toEqual([]);
  });
  await visitorContext.close();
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
