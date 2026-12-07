// The privacy policy reaches a hosted site only once iHear has approved it (2026-11-10; the approved
// path 2026-12-08). Prepares the pages as a Vercel production build would (VERCEL=1,
// VERCEL_ENV=production) and checks what the build output holds:
//   - a draft is left out (page, footer links, sitemap entry), whatever texts or flags are at hand;
//   - an approved policy whose record matches its texts is shown: the page, a footer link on every
//     page, the sitemap entry, indexable, no draft notice; a text or registry changed after the
//     approval, an open decision, a review mark, an email address in the record, approved texts
//     taken from elsewhere, or none at all fail the build, and so do draft texts put in the repository.
// The approved path runs on a TEST-ONLY policy made from the test fixture, in a temporary copy of the
// site's build inputs, so this checkout's data/ and content/ are never touched; once the repository
// itself is approved, the draft gate runs there too, on a pinned draft. Then this checkout is served
// as production and every way in is checked: while a draft, /privacy, /privacy.html, HEAD, a query, a
// trailing slash, other casing, the footers of all public pages, the sitemap and the content API all
// show nothing; once approved, the page, its footer links and the sitemap entry are there. Local only
// (127.0.0.1, disposable data); the local pages are prepared again at the end.
import { spawn, execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FIXTURE_DIR, POLICY_LANGUAGES, REPOSITORY_SOURCES, policyFingerprint } from '../scripts/privacy-policy.mjs';

const origin = 'http://127.0.0.1:3221';
const PAGES = ['/', '/about', '/programs', '/impact', '/team', '/submit-bio', '/stories', '/get-involved', '/academy', '/donate', '/resources', '/faq', '/contact', '/events'];
// What only the draft carries (the stylesheet's class names are not content) ...
const DRAFT_CONTENT = [/class="policy-draft-notice"/, /data-decision="PD-/, /尚未經 iHear 核准/, /Draft — not yet approved by iHear/, /Pending iHear decision PD-/];
// ... and, while it is a draft, no link to it either.
const DRAFT = [...DRAFT_CONTENT, /data-privacy-link/];
const FOOTER_LINK = /<a class="foot-privacy" href="\/privacy" data-privacy-link>/g;
const SITEMAP_ENTRY = /<loc>https:\/\/www\.ihearus\.org\/privacy<\/loc>/;
const DRAFT_STATE = { status: 'draft', effectiveDate: null, approvalRecord: null };
const REPOSITORY_APPROVED = JSON.parse(await readFile('data/privacy-policy.json', 'utf8')).status === 'approved';
// Every setting that decides the privacy page, cleared, so that each build says what it uses.
const CLEAR = { VERCEL: '', VERCEL_ENV: '', VERCEL_URL: '', NETLIFY: '', CONTEXT: '', AWS_LAMBDA_FUNCTION_NAME: '', IHEAR_PRIVACY_PREVIEW: '', IHEAR_PRIVACY_SOURCES: '' };
const HOSTED = { VERCEL: '1', VERCEL_ENV: 'production' };
const PREVIEW_TEXTS = { IHEAR_PRIVACY_SOURCES: FIXTURE_DIR, IHEAR_PRIVACY_PREVIEW: '1' };
const PREPARE = path.resolve('scripts/prepare-public.mjs');

async function filesUnder(directory) {
  const out = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) out.push(...await filesUnder(full));
    else if (/\.(html|xml|json|js|txt)$/i.test(entry.name)) out.push(full);
  }
  return out;
}

/** Prepares the pages of the site in `dir` (this checkout by default) with exactly these settings. */
function prepare(env, dir = '.') {
  return execFileSync(process.execPath, [PREPARE], { cwd: dir, env: { ...process.env, ...CLEAR, ...env }, encoding: 'utf8', windowsHide: true });
}

// A copy of the site's build inputs in a temporary folder, where a build can run with a pinned policy
// status and pinned texts (TEST ONLY) without touching this checkout.
async function siteCopy() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ihear-privacy-gate-'));
  const copy = (from, options) => cp(from, path.join(dir, from), options);
  for (const name of await readdir('.')) if (/\.html$/.test(name) || ['robots.txt', 'sitemap.xml', 'CNAME', 'favicon.ico'].includes(name)) await copy(name);
  for (const folder of ['assets', 'academy-site', FIXTURE_DIR, 'node_modules/@mediapipe/selfie_segmentation']) await copy(folder, { recursive: true });
  for (const name of ['data/content-slots.json', 'data/layout-slots.json', 'data/classroom-entry.json', 'node_modules/browser-image-compression/dist/browser-image-compression.js']) await copy(name);
  return dir;
}

/** Pins the policy of a site copy: its status file and the texts in content/privacy-policy (if any). */
async function pin(dir, { state, texts = null }) {
  await writeFile(path.join(dir, 'data/privacy-policy.json'), `${JSON.stringify(state, null, 2)}\n`);
  await rm(path.join(dir, REPOSITORY_SOURCES), { recursive: true, force: true });
  if (!texts) return;
  await mkdir(path.join(dir, REPOSITORY_SOURCES), { recursive: true });
  for (const [name, text] of Object.entries(texts)) await writeFile(path.join(dir, REPOSITORY_SOURCES, name), text);
}

// A TEST-ONLY approved policy made from the test fixture: every decision taken (but `keepOpen`), the
// record bound to these exact texts. Nothing here is iHear's policy or decision.
const fixtureFile = name => readFile(path.join(FIXTURE_DIR, name), 'utf8');
const FIXTURE_DECISIONS = JSON.parse(await fixtureFile('decisions.json'));
async function approvedPolicy({ keepOpen = null, edit = text => text } = {}) {
  const sources = {};
  for (const language of POLICY_LANGUAGES) {
    const decided = (await fixtureFile(language.file)).replace(language.pending, (marker, id) => (id === keepOpen ? marker : 'DECIDED (TEST ONLY)'));
    sources[language.lang] = edit(decided, language.lang);
  }
  const taken = { decision: 'TEST ONLY', decidedBy: 'TEST ONLY', decidedOn: '2026-11-30', evidence: 'TEST ONLY' };
  const decisions = { ...FIXTURE_DECISIONS, decisions: FIXTURE_DECISIONS.decisions.map(item => (item.id === keepOpen ? item : { ...item, status: 'approved', ...taken })), oauthDecisions: [] };
  const decisionsText = `${JSON.stringify(decisions, null, 2)}\n`;
  return {
    state: { status: 'approved', effectiveDate: '2026-12-01', approvalRecord: { approvedBy: 'TEST ONLY', approvedOn: '2026-11-30', reference: 'TEST ONLY', ...policyFingerprint({ sources, decisionsText }) } },
    texts: { ...Object.fromEntries(POLICY_LANGUAGES.map(language => [language.file, sources[language.lang]])), 'decisions.json': decisionsText },
  };
}

/** No privacy page, no footer link and no sitemap entry in the build output of `dir`. */
async function assertDraftLeftOut(dir, label) {
  assert.ok(!existsSync(path.join(dir, 'public/privacy.html')) && !existsSync(path.join(dir, '.private/privacy.html')), `${label}: no privacy page in the build output`);
  for (const file of [...await filesUnder(path.join(dir, 'public')), ...await filesUnder(path.join(dir, '.private'))]) {
    if (/assets[\\/]site\.css$/.test(file)) continue;
    const text = await readFile(file, 'utf8');
    for (const pattern of DRAFT) assert.doesNotMatch(text, pattern, `${label}: ${file} carries draft content (${pattern})`);
  }
  assert.doesNotMatch(await readFile(path.join(dir, 'public/sitemap.xml'), 'utf8'), /\/privacy</, `${label}: the sitemap does not list the draft`);
}

/** The draft gate on the site in `dir`, whose status is a draft: texts at hand and the preview flag set, a hosted build still leaves it out. */
async function checkDraftGate(dir, label) {
  // First a local preview build in the same folder, so an old privacy page is there to leave behind.
  prepare(PREVIEW_TEXTS, dir);
  assert.ok(existsSync(path.join(dir, '.private/privacy.html')), `${label}: the local preview build has a privacy page`);
  assert.match(prepare({ ...PREVIEW_TEXTS, ...HOSTED }, dir), /privacy policy draft, checked but left out of this build/, `${label}: the build says it left the draft out`);
  await assertDraftLeftOut(dir, `${label}, Vercel production`);
  // A Vercel preview, an unknown host, a missing flag, or no texts at all: left out every time.
  for (const [name, env] of [['Vercel preview', { ...PREVIEW_TEXTS, VERCEL: '1', VERCEL_ENV: 'preview' }], ['unknown host (AWS Lambda)', { ...PREVIEW_TEXTS, AWS_LAMBDA_FUNCTION_NAME: 'x' }], ['flag missing', { IHEAR_PRIVACY_SOURCES: FIXTURE_DIR }], ['flag not exactly 1', { ...PREVIEW_TEXTS, IHEAR_PRIVACY_PREVIEW: 'yes' }], ['no texts', { IHEAR_PRIVACY_PREVIEW: '1' }]]) {
    assert.match(prepare(env, dir), /left out of this build/, `${label}, ${name}: the draft is left out`);
    await assertDraftLeftOut(dir, `${label}, ${name}`);
  }
}

/** The approved policy in the build output of `dir`: the page, a footer link on all 15 pages, the sitemap entry; indexable, no draft notice. */
async function assertApprovedShown(dir, label, log) {
  assert.match(log, /privacy policy approved, shown \(repository texts\)/, `${label}: the build shows the approved policy`);
  for (const folder of ['public', '.private']) {
    const page = await readFile(path.join(dir, folder, 'privacy.html'), 'utf8');
    assert.equal((page.match(/<article class="policy-body" lang="/g) || []).length, 3, `${label}: ${folder}/privacy.html holds the three languages`);
    assert.doesNotMatch(page, /<meta name="robots"/, `${label}: ${folder}/privacy.html may be indexed`);
    for (const pattern of DRAFT_CONTENT) assert.doesNotMatch(page, pattern, `${label}: ${folder}/privacy.html carries draft content (${pattern})`);
  }
  const built = (await readdir(path.join(dir, '.private'))).filter(name => name.endsWith('.html'));
  assert.equal(built.length, 15, `${label}: all 15 pages are built`);
  for (const name of built) assert.equal(((await readFile(path.join(dir, '.private', name), 'utf8')).match(FOOTER_LINK) || []).length, 1, `${label}: ${name} has one footer link to /privacy`);
  assert.match(await readFile(path.join(dir, 'public/sitemap.xml'), 'utf8'), SITEMAP_ENTRY, `${label}: the sitemap lists /privacy`);
}

/** The approved path, on TEST-ONLY policies pinned in the site copy `dir`. */
async function checkApprovedPath(dir) {
  const policy = await approvedPolicy();
  await pin(dir, policy);
  await assertApprovedShown(dir, 'TEST-ONLY approved policy, Vercel production', prepare(HOSTED, dir));
  await assertApprovedShown(dir, 'TEST-ONLY approved policy, no host and no flag', prepare({}, dir));
  const withRecord = changes => ({ ...policy, state: { ...policy.state, approvalRecord: { ...policy.state.approvalRecord, ...changes } } });
  const failures = [
    ['a text changed after the approval', { ...policy, texts: { ...policy.texts, 'zh-Hans.md': `${policy.texts['zh-Hans.md']}\nTEST ONLY: a sentence added after the approval.\n` } }, /The zh-Hans text is not the one approved: it must be approved again/],
    ['the decision registry changed after the approval', { ...policy, texts: { ...policy.texts, 'decisions.json': policy.texts['decisions.json'].replace('"TEST ONLY"', '"TEST ONLY, edited"') } }, /The decision registry is not the one approved: it must be approved again/],
    ['a decision still open', await approvedPolicy({ keepOpen: 'PD-02' }), /An approved policy may contain no open decision[\s\S]*Decisions still open: PD-02/],
    ['a review mark left in', await approvedPolicy({ edit: (text, lang) => (lang === 'zh-Hant' ? `${text}\n〔建議〕TEST ONLY sentence.\n` : text) }), /zh-Hant: an approved text must not carry review marks/],
    ['an email address in the record', withRecord({ approvedBy: 'TEST ONLY <reviewer@example.org>' }), /The approval record's approvedBy must not contain an email address or a link/],
    ['an approved status with no texts', { state: policy.state }, /An approved policy is built from the texts committed in content\/privacy-policy, and there are none/],
    ['draft texts put in the repository', { state: DRAFT_STATE, texts: Object.fromEntries(await Promise.all([...POLICY_LANGUAGES.map(language => language.file), 'decisions.json'].map(async name => [name, await fixtureFile(name)]))) }, /Draft texts must stay outside the repository/],
  ];
  for (const [name, pinned, expected] of failures) {
    await pin(dir, pinned);
    assert.throws(() => prepare(HOSTED, dir), expected, `${name}: the build fails`);
  }
  // Approved, but built from texts outside content/privacy-policy (the fixture, as a preview would be).
  await pin(dir, policy);
  assert.throws(() => prepare({ ...HOSTED, ...PREVIEW_TEXTS }, dir), /An approved policy is built only from the texts committed in content\/privacy-policy/, 'approved texts taken from elsewhere: the build fails');
  return failures.length + 1;
}

let child;
let site;
try {
  // 0. The committed template must stay empty: a privacy.html that carries policy content fails the
  // build (restored right after, whatever happens).
  const template = await readFile('privacy.html', 'utf8');
  try {
    await writeFile('privacy.html', template.replace('<!-- privacy-policy:start -->', '<!-- privacy-policy:start --><article class="policy-body" lang="en" data-policy-lang="en">copied content</article>'));
    assert.throws(() => prepare({}), /privacy.html must stay a template in the repository/, 'A template with content fails the build');
  } finally {
    await writeFile('privacy.html', template);
  }

  // 1. The build output, for both statuses: the approved path on TEST-ONLY policies in a site copy;
  // the draft gate on this checkout while it is a draft, on a pinned draft in the copy once approved.
  site = await siteCopy();
  const failures = await checkApprovedPath(site);
  if (REPOSITORY_APPROVED) {
    await pin(site, { state: DRAFT_STATE });
    await checkDraftGate(site, 'a draft pinned in a site copy');
    await assertApprovedShown('.', 'this checkout (approved), Vercel production', prepare(HOSTED));
  } else {
    await checkDraftGate('.', 'this checkout (draft)');
  }

  // 2. This checkout built and served as production (VERCEL_ENV=production; stores stay on local
  // files). While a draft, the texts are at hand and the preview flag is set, and still nothing shows.
  const texts = REPOSITORY_APPROVED ? {} : PREVIEW_TEXTS;
  prepare({ ...texts, ...HOSTED });
  await mkdir('output', { recursive: true });
  const data = await mkdtemp(path.resolve('output/privacy-gate-'));
  child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', '3221'], {
    env: { ...process.env, ...CLEAR, ...texts, NODE_ENV: 'production', VERCEL_ENV: 'production', POSTGRES_URL: '', DATABASE_URL: '', IHEAR_FORCE_FILE_STORE: '1', IHEAR_TEST_DATA_DIR: data },
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', chunk => { logs += chunk; });
  child.stderr.on('data', chunk => { logs += chunk; });
  let ready = false;
  for (let attempt = 0; attempt < 60 && !ready; attempt++) {
    if (child.exitCode !== null) throw new Error(`Server exited: ${logs}`);
    try { ready = (await fetch(`${origin}/api/content/get?page=%2F`)).ok; } catch {}
    if (!ready) await new Promise(resolve => { setTimeout(resolve, 500); });
  }
  assert.ok(ready, 'Built server starts');
  const redirect = await fetch(`${origin}/privacy.html`, { redirect: 'manual' });
  assert.ok([301, 308].includes(redirect.status) && new URL(redirect.headers.get('location'), origin).pathname === '/privacy', '/privacy.html only redirects to /privacy');
  const sitemap = await (await fetch(`${origin}/sitemap.xml`)).text();
  const content = await (await fetch(`${origin}/api/content/get?page=%2Fprivacy`)).text();
  for (const pattern of DRAFT_CONTENT) assert.doesNotMatch(content, pattern, 'The content API carries no draft text');
  let ways;
  if (REPOSITORY_APPROVED) {
    ways = [['GET', '/privacy'], ['HEAD', '/privacy'], ['GET', '/privacy?lang=en'], ['GET', '/privacy.html']];
    for (const [method, route] of ways) {
      const response = await fetch(origin + route, { method });
      assert.equal(response.status, 200, `${method} ${route} → ${response.status} (${response.url})`);
      if (method === 'HEAD') continue;
      const text = await response.text();
      assert.equal((text.match(/<article class="policy-body" lang="/g) || []).length, 3, `${method} ${route} shows the three languages`);
      assert.doesNotMatch(text, /<meta name="robots" content="noindex">/, `${method} ${route} may be indexed`);
      for (const pattern of DRAFT_CONTENT) assert.doesNotMatch(text, pattern, `${method} ${route} shows draft content`);
    }
    for (const page of PAGES) {
      const response = await fetch(origin + page);
      assert.equal(response.status, 200, page);
      const html = await response.text();
      assert.equal((html.match(FOOTER_LINK) || []).length, 1, `${page} links to /privacy in its footer`);
      for (const pattern of DRAFT_CONTENT) assert.doesNotMatch(html, pattern, `${page} shows draft content`);
    }
    assert.match(sitemap, SITEMAP_ENTRY, 'The served sitemap lists /privacy');
  } else {
    ways = [['GET', '/privacy'], ['HEAD', '/privacy'], ['GET', '/privacy?lang=en'], ['GET', '/privacy/'], ['GET', '/Privacy'], ['GET', '/privacy.html'], ['GET', '/PRIVACY.html']];
    for (const [method, route] of ways) {
      const response = await fetch(origin + route, { method });
      assert.equal(response.status, 404, `${method} ${route} → ${response.status} (${response.url})`);
      const text = method === 'HEAD' ? '' : await response.text();
      for (const pattern of DRAFT) assert.doesNotMatch(text, pattern, `${method} ${route} shows draft content`);
    }
    for (const page of PAGES) {
      const response = await fetch(origin + page);
      assert.equal(response.status, 200, page);
      const html = await response.text();
      for (const pattern of DRAFT) assert.doesNotMatch(html, pattern, `${page} shows draft content`);
      assert.doesNotMatch(html, /href="\/privacy"/, `${page} links to the draft`);
    }
    assert.doesNotMatch(sitemap, /\/privacy</, 'The served sitemap does not list the draft');
  }
  console.log(`Privacy production gate passed (this checkout: ${REPOSITORY_APPROVED ? 'approved' : 'draft'}). Approved path on a TEST-ONLY policy in a site copy: shown in a hosted and a local build (page, 15 footer links, sitemap, indexable, no draft notice); ${failures} broken approvals fail the build. Draft gate${REPOSITORY_APPROVED ? ' on a pinned draft in the copy' : ''}: the hosted build output holds no draft (page, footer links, sitemap), nor do 5 other builds. Served as production: ${REPOSITORY_APPROVED ? `${ways.length} ways to /privacy answer 200 with the approved page, ${PAGES.length} public pages link to it, the sitemap lists it` : `${ways.length} ways to /privacy answer 404, ${PAGES.length} public pages carry no link or draft text, sitemap clean`}; content API clean.`);
} finally {
  child?.kill();
  if (site) await rm(site, { recursive: true, force: true });
  // Back to the default local pages (a draft is left out; an approved policy is shown).
  prepare({});
}
