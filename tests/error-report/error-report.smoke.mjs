// Error reports in a real page and a real browser (2026-11-29): the built application, the site's
// own relay, and a stand-in for Sentry on this machine that remembers what it was sent. Nothing
// here talks to Sentry: the DSN below is made up, and the relay is told to forward to the stand-in
// (ERROR_REPORT_STAND_IN, which is read on a developer's own machine only).
//
// It needs a build made WITH the made-up DSN, because a page's DSN is put in at build time:
//   NEXT_PUBLIC_SENTRY_DSN=<the DSN below> npm run build
//   node tests/error-report/error-report.smoke.mjs
// It proves our pages, our relay and our rules. It says nothing about Sentry itself, about real
// Zoom, or about the production site.
import { createServer } from 'node:http';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium, firefox, webkit } from '@playwright/test';
import { localContext, startAcademyServer } from '../helpers/academy-smoke.mjs';
import { PAGE_REPORT_LIMIT, RELAY_LIMIT_PER_MINUTE, ENVELOPE_MAX_BYTES, parseEnvelope } from '../../lib/error-report/envelope.mjs';

export const MADE_UP_DSN = 'https://0123456789abcdef0123456789abcdef@o4500000000000000.ingest.us.sentry.io/4500000000000001';
const KEY = 'Zq3vX9a_BcD4eF5gH6iJ7kL8mN9oP0qR1sT2uV3wX4y';   // made up, in the form of a classroom key
const ROOM = 'ROOM-0123456789abcdef0123456789abcdef';        // made up, in the form of a lesson's id
const SITE_COOKIE = 'planted-site-cookie-0123456789';        // made up, a cookie of this site's own
const sitePort = Number(process.env.ERROR_REPORT_SMOKE_PORT ?? 3362), standInPort = sitePort + 1;

// --- the stand-in for Sentry ------------------------------------------------------------------
const received = [];
const standIn = createServer((request, response) => {
  const parts = [];
  request.on('data', part => parts.push(part));
  request.on('end', () => {
    received.push({ at: Date.now(), url: request.url, headers: request.headers, bytes: Buffer.concat(parts) });
    response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  });
});
await new Promise(resolve => { standIn.listen(standInPort, '127.0.0.1', resolve); });
const eventsReceived = () => received.flatMap(one => (parseEnvelope(new Uint8Array(one.bytes))?.items ?? []).map(item => JSON.parse(item.payload)));

Object.assign(process.env, {
  NEXT_PUBLIC_SENTRY_DSN: MADE_UP_DSN, ERROR_REPORT_STAND_IN: `http://127.0.0.1:${standInPort}/api/4500000000000001/envelope/`,
  VERCEL_ENV: '', CLASSROOM_PROVIDER: 'synthetic', CLASSROOM_DRIVE: 'local',
});
const server = await startAcademyServer({ port: sitePort, secret: 'error-report-local-acceptance-only', owners: ['error-report-owner@example.test'], name: 'error-report' });
const { origin, directory } = server;
const report = { startedAt: new Date().toISOString(), origin, sentry: 'a stand-in on this machine', checks: [], notes: {}, externalRequests: [], status: 'running' };
let browser, failure;

async function check(id, name, action) {
  try { await action(); report.checks.push({ id, name, status: 'PASS' }); console.log(`PASS ${id} ${name}`); }
  catch (error) { report.checks.push({ id, name, status: 'FAIL', error: error.message }); throw error; }
}
const equal = (got, wanted, what) => { if (JSON.stringify(got) !== JSON.stringify(wanted)) throw new Error(`${what}: got ${JSON.stringify(got)}, wanted ${JSON.stringify(wanted)}`); };
const truthy = (value, what) => { if (!value) throw new Error(what); };
const pause = ms => new Promise(resolve => { setTimeout(resolve, ms); });
async function until(what, test, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await test();
    if (value) return value;
    if (Date.now() > end) throw new Error(`not within ${ms} ms: ${what}`);
    await pause(100);
  }
}
// A page with a record of the scripts it loaded and of what it sent to the relay.
async function open(context, address) {
  const page = await context.newPage();
  const scripts = new Map(), relayed = [], cookiesSent = [];
  page.on('response', async response => {
    const url = response.url();
    if (response.request().resourceType() === 'script') { try { scripts.set(url, await response.text()); } catch { scripts.set(url, ''); } }
    if (new URL(url).pathname === '/api/error-report') {
      relayed.push({ status: response.status(), method: response.request().method() });
      // The cookies the page's own request to the relay carried.
      try { cookiesSent.push((await response.request().allHeaders()).cookie ?? ''); } catch { cookiesSent.push('(unreadable)'); }
    }
  });
  await page.goto(`${origin}${address}`, { waitUntil: 'load' });
  return { page, scripts, relayed, cookiesSent };
}
const hasHook = page => page.evaluate(() => typeof window.__ihearReport === 'function');
// As in the classroom's own browsers check: over http://localhost WebKit applies the production
// CSP's upgrade-insecure-requests and asks for every script by https, which this local server does
// not serve. Only that directive is dropped from a page's answer; served by https it changes
// nothing. Every other request goes on to the context's own rule (nothing outside this site).
async function withoutUpgrade(context) {
  await context.route('**/*', async route => {
    if (route.request().resourceType() !== 'document' || new URL(route.request().url()).origin !== origin) return route.fallback();
    const response = await route.fetch();
    const headers = { ...response.headers() };
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === 'content-security-policy') headers[key] = headers[key].split(';').map(part => part.trim()).filter(part => part && part.toLowerCase() !== 'upgrade-insecure-requests').join('; ');
    }
    return route.fulfill({ response, headers });
  });
}
// A request as a page of this site sends it: a browser names the page's site (Origin) with every
// POST. `from: null` leaves it out, as a program that is no browser does.
const post = (body, { from = origin, ...headers } = {}) => fetch(`${origin}/api/error-report`, { method: 'POST', headers: { 'content-type': 'text/plain;charset=UTF-8', ...(from ? { origin: from } : {}), ...headers }, body });
const envelopeOf = (dsn, event) => `${JSON.stringify({ dsn })}\n${JSON.stringify({ type: 'event' })}\n${JSON.stringify(event)}\n`;

try {
  browser = await chromium.launch();
  const context = await localContext(browser, origin, { external: report.externalRequests });

  let home, room;
  await check('EB-1', 'a page that is not a classroom loads no error reporting and sends nothing', async () => {
    home = await open(context, '/');
    await pause(2500);
    equal(await hasHook(home.page), false, 'the hook on the home page');
    equal(home.relayed.length, 0, 'requests to the relay from the home page');
    truthy(![...home.scripts.values()].some(text => text.includes('__ihearReport')), 'a script of the home page carries the error-report chunk');
  });

  await check('EB-2', 'a classroom address loads it, in a script no other page asked for', async () => {
    room = await open(context, '/classroom');
    try { await until('the hook on a classroom page', () => hasHook(room.page), 12_000); }
    catch (error) { throw new Error(`${error.message} (was the build made with NEXT_PUBLIC_SENTRY_DSN=${MADE_UP_DSN} ?)`); }
    const carrying = [...room.scripts].filter(([, text]) => text.includes('__ihearReport')).map(([url]) => url);
    equal(carrying.length, 1, 'scripts that carry the error-report chunk');
    truthy(!home.scripts.has(carrying[0]), 'the home page loaded the same script');
    report.notes.chunk = { path: new URL(carrying[0]).pathname, bytes: Buffer.byteLength(room.scripts.get(carrying[0])) };
  });

  await check('EB-3', 'an error nobody caught reaches the stand-in through the relay, rebuilt', async () => {
    const before = eventsReceived().length;
    await context.addCookies([{ name: 'check_site_cookie', value: SITE_COOKIE, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    await room.page.evaluate(([room, key]) => { setTimeout(() => { throw new Error(`check: could not open /classroom/${room}#k=${key} for someone@example.com`); }, 0); }, [ROOM, KEY]);
    await until('one report at the stand-in', () => eventsReceived().length === before + 1);
    const event = eventsReceived().at(-1), text = JSON.stringify(event), sent = received.at(-1);
    equal(event.exception.values.at(-1).value, 'check: could not open /classroom/:id for [email]', 'the error\'s words');
    for (const planted of [KEY, ROOM, 'someone@example.com']) truthy(!text.includes(planted), `${planted.slice(0, 12)}… left the site`);
    equal(event.request.url, `${origin}/classroom`, 'the page\'s address');
    truthy(/Chrome|Chromium/.test(event.request.headers['User-Agent']), 'the browser\'s own description is missing');
    equal([event.environment, event.user, event.sdk.settings.infer_ip], ['local', undefined, 'never'], 'site, user, IP');
    equal(Object.keys(event).sort().filter(key => !['breadcrumbs', 'debug_meta', 'release', 'tags', 'message', 'transaction', 'fingerprint', 'contexts'].includes(key)), ['environment', 'event_id', 'exception', 'level', 'platform', 'request', 'sdk', 'timestamp'], 'the report\'s fields');
    truthy(event.exception.values.at(-1).stacktrace?.frames?.length > 0, 'no place in the code');
    // What the relay itself sent on: no cookie, no address of the person.
    equal([sent.headers.cookie, sent.headers['x-forwarded-for'], sent.headers['content-type']], [undefined, undefined, 'application/x-sentry-envelope'], 'the relay\'s own request');
    // The stand-in has the report before the relay has answered the page: the answer is waited for.
    await until('the relay\'s answer to the page', () => room.relayed.length === 1);
    equal(room.relayed[0], { status: 200, method: 'POST' }, 'the relay\'s answer to the page');
    // The page's report goes to the relay as its other requests do, with the site's own cookie: a
    // protected test site turns away a request without one (met on the test site, 2026-12-01).
    // The relay hands none of it on, neither as a header nor in what it sends.
    await until('the record of the page\'s own request', () => room.cookiesSent.length === 1);
    truthy(room.cookiesSent[0].includes(SITE_COOKIE), `the page's report went to the relay without the site's own cookie (${room.cookiesSent[0] || 'no cookie'})`);
    truthy(!sent.bytes.toString('utf8').includes(SITE_COOKIE) && !JSON.stringify(sent.headers).includes(SITE_COOKIE), 'the site\'s cookie left the site');
  });

  await check('EB-4', 'an error the page\'s own code hands over arrives with where it was, and a promise nobody answered arrives too', async () => {
    const before = eventsReceived().length;
    await room.page.evaluate(() => { window.__ihearNote('check step', { tries: 2, name: 'not a plain value'.repeat(20) }); window.__ihearReport(new Error('check: handed over'), 'smoke-check'); });
    await until('the handed-over report', () => eventsReceived().length === before + 1);
    const handed = eventsReceived().at(-1);
    equal(handed.tags, { where: 'smoke-check' }, 'tags');
    equal(handed.breadcrumbs?.at(-1)?.category, 'ihear', 'the note on the way');
    equal(handed.breadcrumbs.at(-1).data.tries, 2, 'the note\'s number');
    await room.page.evaluate(() => { void Promise.reject(new Error('check: nobody answered')); });
    await until('the unanswered promise', () => eventsReceived().length === before + 2);
    equal(eventsReceived().at(-1).exception.values.at(-1).value, 'check: nobody answered', 'the promise\'s words');
    // An error thrown while React draws the page, with no error boundary of the app's own: Next.js
    // hands it to the browser's reportError() (see lib/error-report/client.ts). The same call here.
    await room.page.evaluate(() => { window.reportError(new Error('check: while drawing')); });
    await until('the error handed to reportError()', () => eventsReceived().length === before + 3);
    equal(eventsReceived().at(-1).exception.values.at(-1).value, 'check: while drawing', 'the drawing error\'s words');
  });

  await check('EB-5', `one page sends ${PAGE_REPORT_LIMIT} reports at most`, async () => {
    await room.page.evaluate(count => { for (let index = 0; index < count; index += 1) window.__ihearReport(new Error(`check: number ${index}`), 'limit'); }, PAGE_REPORT_LIMIT + 5);
    await pause(4000);
    const fromThisPage = room.relayed.filter(one => one.method === 'POST').length;
    truthy(fromThisPage <= PAGE_REPORT_LIMIT, `the page sent ${fromThisPage} reports`);
    truthy(fromThisPage >= PAGE_REPORT_LIMIT - 1, `the page sent only ${fromThisPage} reports (the limit is ${PAGE_REPORT_LIMIT})`);
    report.notes.sentByOnePage = fromThisPage;
  });

  await check('EB-6', 'no page asked anything of Sentry: the reports went through this site alone', async () => {
    // (A page's own outside pictures, such as the home page's video thumbnail, are not this check's
    // matter; they are listed in the report. The helper lets no outside request through anyway.)
    const hosts = [...new Set(report.externalRequests.map(url => new URL(url).hostname))];
    report.notes.otherSitesAskedFor = hosts;
    equal(hosts.filter(host => /sentry/i.test(host)), [], 'requests to Sentry from a page');
    // And of all the relay has sent on so far (the page's reports since EB-3 came with the site's
    // cookie), none carries a cookie, as a header or inside.
    truthy(received.length >= PAGE_REPORT_LIMIT - 1, `the stand-in has only ${received.length} reports`);
    equal(received.filter(one => one.headers.cookie !== undefined || JSON.stringify(one.headers).includes(SITE_COOKIE) || one.bytes.toString('utf8').includes(SITE_COOKIE)).length, 0, 'reports the relay sent on with a cookie');
    report.notes.forwardedWithoutCookie = received.length;
  });

  // Before the relay's allowance for this machine's address is used up below (EB-8).
  await check('EB-9', 'pages in Firefox and WebKit get their reports through the relay too: each names this site as its origin', async () => {
    const engines = [['firefox', firefox], ['webkit', webkit]];
    for (const [name, engine] of engines) {
      const before = eventsReceived().length;
      const other = await engine.launch();
      try {
        const itsContext = await localContext(other, origin, { external: report.externalRequests });
        if (engine === webkit) await withoutUpgrade(itsContext);
        const its = await open(itsContext, '/classroom');
        await until(`the hook in ${name}`, () => hasHook(its.page), 12_000);
        await its.page.evaluate(name => { window.__ihearReport(new Error(`check: from ${name}`), 'engine-check'); }, name);
        await until(`the report from ${name}`, () => eventsReceived().length === before + 1);
        equal(eventsReceived().at(-1).exception.values.at(-1).value, `check: from ${name}`, `${name}'s words`);
        await until(`the relay's answer to ${name}`, () => its.relayed.length === 1);
        equal(its.relayed[0], { status: 200, method: 'POST' }, `the relay's answer to ${name}`);
      } finally {
        await other.close();
      }
    }
    report.notes.enginesChecked = ['chromium', ...engines.map(([name]) => name)];
  });

  await check('EB-7', 'the relay refuses what is not this site\'s own error report', async () => {
    const event = { message: 'refused or not' };
    const before = received.length;
    equal((await post(envelopeOf(MADE_UP_DSN, event), { from: 'https://elsewhere.example' })).status, 403, 'another site\'s page');
    equal((await post(envelopeOf(MADE_UP_DSN, event), { from: null })).status, 403, 'a sender that names no origin (no browser)');
    equal((await post(envelopeOf(MADE_UP_DSN.replace('/4500000000000001', '/4500000000000002'), event))).status, 400, 'another project');
    equal((await post('not an envelope')).status, 400, 'not an envelope');
    equal((await post('x'.repeat(ENVELOPE_MAX_BYTES + 10))).status, 413, 'too large');
    equal((await post(`${JSON.stringify({ dsn: MADE_UP_DSN })}\n${JSON.stringify({ type: 'session' })}\n${JSON.stringify({ sid: 'x' })}\n`)).status, 200, 'an item that is no error: taken and dropped');
    equal(received.length, before, 'none of them was forwarded');
    equal((await fetch(`${origin}/api/error-report`)).status, 405, 'GET');
  });

  await check('EB-8', `the relay holds one address to ${RELAY_LIMIT_PER_MINUTE} a minute`, async () => {
    const statuses = [];
    for (let index = 0; index < RELAY_LIMIT_PER_MINUTE + 8; index += 1) statuses.push((await post(envelopeOf(MADE_UP_DSN, { message: `limit ${index}` }))).status);
    truthy(statuses.includes(429), `no request was held back: ${statuses.join(',')}`);
    truthy(statuses.every(status => status === 200 || status === 429), `an unexpected answer: ${statuses.join(',')}`);
  });

  report.notes.notChecked = ['an error thrown while React draws the page (the app has no error boundary of its own)', 'an error on the server (instrumentation.ts): unit tests only', 'Sentry itself', 'real Zoom'];
  report.status = 'PASS';
} catch (error) {
  failure = error;
  report.status = 'FAIL';
  report.failure = error.message;
} finally {
  report.endedAt = new Date().toISOString();
  report.notes.reportsAtTheStandIn = received.length;
  await browser?.close().catch(() => undefined);
  server.child.kill();
  await new Promise(resolve => { standIn.close(resolve); standIn.closeAllConnections?.(); });
  await writeFile(path.join(directory, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`${report.status}: ${report.checks.filter(one => one.status === 'PASS').length}/${report.checks.length} checks; report in ${path.relative(process.cwd(), directory)}`);
}
if (failure) { console.error(failure.message); process.exit(1); }
