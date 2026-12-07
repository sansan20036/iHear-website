// Exercise the actual built Next routes; only local, read-only HTTP requests.
import { execFileSync, spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import path from 'node:path';
const origin = 'http://127.0.0.1:3214';
const pages = ['/', '/about', '/programs', '/impact', '/team', '/submit-bio', '/stories', '/get-involved', '/academy', '/donate', '/resources', '/faq', '/contact', '/events', '/privacy'];
const academyPath = '/academy/courses';
const academyAssets = '/academy/courses';
const academyCanonical = `https://www.ihearus.org${academyPath}`;

function tags(html, name) {
  return [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, 'gi'))].map(([tag]) =>
    Object.fromEntries([...tag.matchAll(/([\w:-]+)\s*=\s*(["'])(.*?)\2/g)].map(([, key, , value]) =>
      [key.toLowerCase(), value.replace(/&amp;/g, '&')])));
}

const checkedAssets = new Set();
async function checkAcademyAsset(value, base) {
  const url = new URL(value, base);
  if (url.origin !== origin) return;
  assert.ok(url.pathname.startsWith(`${academyAssets}/`), `Academy asset stays within its directory: ${url.pathname}`);
  if (checkedAssets.has(url.href)) return;
  checkedAssets.add(url.href);
  const response = await fetch(url);
  assert.equal(response.status, 200, `Academy asset: ${url.pathname}`);
  const contentType = response.headers.get('content-type') || '';
  assert.doesNotMatch(contentType, /html/i, `Asset must not fall back to HTML: ${url.pathname}`);
  const bytes = await response.arrayBuffer();
  assert.ok(bytes.byteLength > 0, `Academy asset is not empty: ${url.pathname}`);
  const text = new TextDecoder().decode(bytes);
  assert.doesNotMatch(text.slice(0, 200), /^\s*(?:<!doctype\s+html|<html\b)/i, `Asset body must not be HTML: ${url.pathname}`);
  if (/\.css$/i.test(url.pathname)) {
    assert.match(contentType, /text\/css/i, `CSS content type: ${url.pathname}`);
    const references = [
      ...[...text.matchAll(/url\(\s*(["']?)(.*?)\1\s*\)/gi)].map(match => match[2]),
      ...[...text.matchAll(/@import\s+(["'])(.*?)\1/gi)].map(match => match[2]),
    ];
    for (const reference of references) await checkAcademyAsset(reference, url);
  }
}

async function checkAcademyPage(page, lang) {
  const url = origin + page + '?entry=official';
  const direct = await fetch(origin + page, { redirect: 'manual' });
  assert.equal(direct.status, 200, `Queryless course URL no longer redirects: ${page}`);
  const response = await fetch(url);
  assert.equal(response.status, 200, page);
  assert.equal(response.url, url, `Clean Academy URL has no redirect: ${page}`);
  assert.match(response.headers.get('content-type') || '', /text\/html/i, page);
  // Course pages carry the current published prices, so no cache may keep an older copy.
  assert.match(response.headers.get('cache-control') || '', /no-store/, page);
  assert.equal(response.headers.get('vercel-cdn-cache-control'), 'no-store', page);
  const html = await response.text();
  assert.equal(tags(html, 'html')[0]?.lang, lang, `Academy language: ${page}`);
  assert.doesNotMatch(html, /data-academy-admin=|class="academy-edit-trigger|class="academy-admin-toolbar/, `No editing controls for visitors: ${page}`);
  assert.doesNotMatch(html, /chatgpt\.(?:site|com)|openai-sidetron|hide-editor\.js/i, `Academy is independent of GPT hosting: ${page}`);
  const scripts = tags(html, 'script');
  assert.doesNotMatch(scripts.map(script => script.src || '').join('\n'), /(?:\/api\/auth(?:\/|\b)|\/auth\.js(?:\?|$))/i, `Academy has no authentication scripts: ${page}`);
  assert.equal(scripts.filter(script => script.src === `${academyAssets}/inquiry.js`).length, 1, `Academy inquiry behavior is deployed: ${page}`);
  const inquiryForms = tags(html, 'form');
  assert.equal(inquiryForms.length, 1, `One Academy inquiry form: ${page}`);
  assert.equal(inquiryForms[0].action, '/api/academy-inquiry', `Academy sends to its own email API: ${page}`);
  assert.equal(inquiryForms[0].method?.toLowerCase(), 'post', `Academy inquiry uses POST: ${page}`);
  assert.equal(inquiryForms[0]['data-locale'], lang, `Academy inquiry locale: ${page}`);
  const inquiryControls = [...tags(html, 'input'), ...tags(html, 'textarea'), ...tags(html, 'select')].filter(field => !['currency', 'duration', 'tutor', 'plan'].includes(field.name));
  assert.deepEqual(inquiryControls.map(field => field.name).sort(), ['availability', 'contactMethod', 'email', 'firstName', 'gradeLevel', 'lastName', 'location', 'message', 'phone', 'sessionFormat', 'startTime', 'subject', 'website'], `Both languages keep the same inquiry fields: ${page}`);
  assert.equal(inquiryControls.find(field => field.name === 'website')?.tabindex, '-1', `Spam trap stays out of the keyboard order: ${page}`);
  assert.match(html, /id="inquiry-privacy"[\s\S]*ihearprogram@gmail\.com[\s\S]*Resend/, `Inquiry privacy notice names the recipient and email service: ${page}`);
  assert.doesNotMatch(html, /href="mailto:[^"]*body=/, `The email-draft button is replaced by the form: ${page}`);
  const registration = tags(html, 'a').filter(link => /forms\.gle|docs\.google\.com\/forms/.test(link.href || ''));
  if (lang === 'zh-Hant') {
    assert.deepEqual(registration.map(link => link.href), ['https://forms.gle/NoTSzGmf4nW2aWPT7'], 'Chinese page links to the English communication registration form');
    assert.equal(registration[0].target, '_blank', 'Registration form opens in a new tab');
    for (const protection of ['noopener', 'noreferrer']) assert.ok(registration[0].rel?.split(' ').includes(protection), `Registration link requires ${protection}`);
  } else {
    assert.equal(registration.length, 0, 'English page has only the inquiry form');
  }

  const links = tags(html, 'link');
  const canonical = links.filter(link => link.rel === 'canonical');
  assert.deepEqual(canonical.map(link => link.href), [`https://www.ihearus.org${page}`], `Academy canonical: ${page}`);
  const alternates = links.filter(link => link.rel === 'alternate' && link.hreflang);
  assert.equal(alternates.length, 3, `Three Academy language alternates: ${page}`);
  assert.deepEqual(Object.fromEntries(alternates.map(link => [link.hreflang, link.href])), {
    en: academyCanonical,
    'zh-Hant': `${academyCanonical}/zh`,
    'x-default': academyCanonical,
  }, `Academy hreflang URLs: ${page}`);

  for (const [language, destination] of [['en', academyPath], ['zh-Hant', `${academyPath}/zh`]]) {
    const switches = tags(html, 'a').filter(link => link.lang === language);
    assert.equal(switches.length, 2, `Header and footer ${language} language links: ${page}`);
    for (const link of switches) assert.equal(link.href, `${destination}?entry=official`, `Language destination avoids cached previous redirects: ${page}`);
  }

  for (const section of ['subjects', 'approach', 'learners', 'tutors', 'pricing', 'purpose', 'faq', 'start']) {
    assert.match(html, new RegExp(`id=["']${section}["']`), `Complete Academy section ${section}: ${page}`);
  }
  for (const price of ['NT$800', 'NT$1,000', 'NT$1,400', 'NT$7,200', 'NT$9,000', 'NT$12,600', 'US$25', 'US$34', 'US$45', 'US$225', 'US$306', 'US$405']) {
    assert.ok(html.includes(price), `Academy price ${price}: ${page}`);
  }
  assert.doesNotMatch(html, /\$35\b|\$40\b|\$330\b|\$380\b|USD 35|USD 40|USD 330|USD 380|Save \$20|節省 USD/, `No previous Academy prices: ${page}`);
  assert.match(html, new RegExp(`name="currency" value="${lang === 'zh-Hant' ? 'TWD' : 'USD'}" checked`), `Default Academy currency: ${page}`);

  const head = await fetch(url, { method: 'HEAD' });
  assert.equal(head.status, 200, `HEAD ${page}`);
  assert.match(head.headers.get('content-type') || '', /text\/html/i, `HEAD content type: ${page}`);
  assert.equal(await head.text(), '', `HEAD has no response body: ${page}`);
  for (const [alias, destination] of [[`${page}/`, origin + page], [`${page}/?entry=official`, url], [`${page}/index.html`, url]]) {
    const redirect = await fetch(origin + alias, { redirect: 'manual' });
    assert.ok([301, 308].includes(redirect.status), `Permanent redirect: ${alias}`);
    assert.equal(new URL(redirect.headers.get('location'), origin).href, destination, `Redirect destination: ${alias}`);
    const final = await fetch(origin + alias);
    assert.equal(final.status, 200, `Redirect resolves successfully: ${alias}`);
    assert.equal(final.url, destination, `Redirect resolves to course URL: ${alias}`);
    assert.equal(tags(await final.text(), 'html')[0]?.lang, lang, `Redirect retains language: ${alias}`);
  }

  const resources = [
    ...tags(html, 'img').map(img => img.src),
    ...scripts.map(script => script.src),
    ...links.filter(link => !['canonical', 'alternate'].includes(link.rel)).map(link => link.href),
  ].filter(Boolean);
  assert.ok(resources.length > 0, `Academy has linked resources: ${page}`);
  for (const resource of resources) await checkAcademyAsset(resource, url);
}

await mkdir('output', { recursive: true });
// While the policy is a draft, the privacy page is left out of a default build (fail closed): render
// it from the test fixture in an explicit local preview, and put the default pages back at the end.
// Once approved (data/privacy-policy.json), every build shows the approved texts from the repository.
const privacyApproved = JSON.parse(await readFile('data/privacy-policy.json', 'utf8')).status === 'approved';
const privacyPreview = privacyApproved
  ? { IHEAR_PRIVACY_PREVIEW: '', IHEAR_PRIVACY_SOURCES: '', VERCEL_ENV: '' }
  : { IHEAR_PRIVACY_PREVIEW: '1', IHEAR_PRIVACY_SOURCES: 'tests/fixtures/privacy-policy', VERCEL_ENV: '' };
execFileSync(process.execPath, ['scripts/prepare-public.mjs'], { env: { ...process.env, ...privacyPreview }, stdio: 'pipe' });
const isolatedData = await mkdtemp(path.resolve('output/public-smoke-'));
const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', '3214'], {
  env: { ...process.env, ...privacyPreview, NODE_ENV: 'production', VERCEL: '', NETLIFY: '', CONTEXT: '', POSTGRES_URL: '', DATABASE_URL: '', IHEAR_FORCE_FILE_STORE: '1', IHEAR_TEST_DATA_DIR: isolatedData },
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '';
child.stdout.on('data', chunk => { logs += chunk; });
child.stderr.on('data', chunk => { logs += chunk; });
try {
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    if (child.exitCode !== null) throw new Error(`Server exited: ${logs}`);
    try { if ((await fetch(origin + '/api/content/get?page=%2F')).ok) { ready = true; break; } } catch {}
    await new Promise(resolve => { setTimeout(resolve, 500); });
  }
  assert.ok(ready, 'Built server starts');
  for (const page of pages) {
    const response = await fetch(origin + page);
    assert.equal(response.status, 200, page);
    assert.match(response.headers.get('cache-control'), /no-store/);
    const html = await response.text();
    const seed = JSON.parse(html.match(/id="ihear-published-content" type="application\/json">([\s\S]*?)<\/script>/)[1]);
    assert.equal(seed.page, page);
    const content = await (await fetch(origin + '/api/content/get?page=' + encodeURIComponent(page))).json();
    assert.deepEqual(seed.store.locales, content.locales);
    const legacy = await fetch(origin + (page === '/' ? '/index' : page) + '.html');
    assert.equal(legacy.status, 200, page + '.html');
    assert.match(await legacy.text(), /id="ihear-published-content"/);
    if (page === '/') {
      assert.deepEqual(seed.metrics, (await (await fetch(origin + '/api/site-metrics')).json()).metrics);
    }
    if (page === '/academy') {
      const links = tags(html, 'a');
      const primary = links.find(link => link['data-layout-link'] === 'academy.acad.courses.href');
      const secondary = links.find(link => link['data-layout-link'] === 'academy.acad.email.href');
      assert.equal(primary?.href, `${academyPath}/zh?entry=official`, 'Introduction leads to the complete Chinese course site before email');
      assert.equal(primary?.['data-editable-content'], 'academy.acad.courses', 'Course link has its own content key, separate from the old inquiry label');
      assert.equal(secondary?.href, 'mailto:ihearprogram@gmail.com?subject=iHear%20Academy%20pricing', 'Existing optional pricing inquiry is preserved');
      assert.match(html, /id=["']academy["']/, 'Existing introduction anchor remains available');
    }
    const academyLinks = tags(html, 'a').filter(link => link['data-editable-content'] === 'site.footer.prog4');
    assert.ok(academyLinks.length > 0, `Official navigation still includes Academy: ${page}`);
    for (const link of academyLinks) assert.equal(new URL(link.href, origin + page).pathname, '/academy', `Official navigation opens the Academy introduction: ${page}`);
  }
  await checkAcademyPage(academyPath, 'en');
  await checkAcademyPage(`${academyPath}/zh`, 'zh-Hant');
  for (const [alias, destination, permanent] of [
    ['/academy.html', '/academy', true],
    ['/academy/index.html', '/academy', true],
    ['/academy/en', `${academyPath}?entry=official`, false],
    ['/academy/en/index.html', `${academyPath}?entry=official`, false],
  ]) {
    const redirect = await fetch(origin + alias, { redirect: 'manual' });
    assert.ok((permanent ? [301, 308] : [302, 307]).includes(redirect.status), `Academy alias has the intended redirect status: ${alias}`);
    assert.equal(new URL(redirect.headers.get('location'), origin).href, origin + destination, `Old Academy URL keeps its intended destination: ${alias}`);
    const final = await fetch(origin + alias);
    assert.equal(final.status, 200, `Old Academy URL remains usable: ${alias}`);
    assert.equal(final.url, origin + destination, `Old Academy URL resolves without a redirect loop: ${alias}`);
  }
  // The privacy policy (2026-11-10): in three languages chosen like every page, linked from every
  // public page's footer and listed in the sitemap. A draft (local preview) is not indexed and says it
  // is a draft in every language; an approved policy is indexable and carries no draft notice or mark.
  for (const [cookie, lang, title] of [['en', 'en', 'Privacy Policy'], ['zhTW', 'zh-Hant', '隱私權政策'], ['zhCN', 'zh-Hans', '隐私政策']]) {
    const response = await fetch(origin + '/privacy', { headers: { cookie: `ihear-lang=${cookie}` } });
    assert.equal(response.status, 200, `/privacy (${cookie})`);
    const html = await response.text();
    assert.equal(tags(html, 'html')[0]?.lang, lang, `Privacy page language: ${cookie}`);
    assert.equal(tags(html, 'meta').filter(meta => meta.name === 'robots' && meta.content === 'noindex').length, privacyApproved ? 0 : 1, privacyApproved ? 'The approved policy may be indexed' : 'A draft policy is not indexed');
    assert.deepEqual(tags(html, 'article').map(article => article.lang), ['en', 'zh-Hant', 'zh-Hans'], 'All three languages are in the page');
    assert.equal((html.match(/class="policy-draft-notice"/g) || []).length, privacyApproved ? 0 : 3, privacyApproved ? 'The approved policy carries no draft notice' : 'Every language says it is a draft');
    if (privacyApproved) assert.doesNotMatch(html, /data-decision="PD-/, 'The approved policy shows no open decision');
    assert.ok(html.includes(`<h1 id="privacy-${lang}-title">${title}</h1>`), `Privacy title: ${lang}`);
    assert.equal(tags(html, 'link').find(link => link.rel === 'canonical')?.href, 'https://www.ihearus.org/privacy');
  }
  for (const page of pages) {
    const html = await (await fetch(origin + page)).text();
    const links = [...html.matchAll(/<a class="foot-privacy" href="([^"]+)" data-privacy-link>/g)];
    assert.equal(links.length, 1, `Footer privacy link: ${page}`);
    assert.equal(links[0][1], '/privacy', `Footer privacy link target: ${page}`);
  }
  const sitemap = await (await fetch(origin + '/sitemap.xml')).text();
  assert.match(sitemap, /<loc>https:\/\/www\.ihearus\.org\/privacy<\/loc>/, 'Sitemap lists the privacy policy');
  assert.equal((await fetch(origin + '/privacy', { method: 'HEAD' })).status, 200, 'HEAD /privacy');
  assert.equal((await fetch(origin + '/unknown-page')).status, 404);
  console.log(`Built public routes passed: ${pages.length} current-data pages and two complete Academy locales; canonical/language URLs, HEAD, redirects, ${checkedAssets.size} Academy resources, official Academy navigation and unknown-route protection.`);
} catch (error) { console.error(logs.slice(-3000)); throw error; }
finally {
  child.kill();
  execFileSync(process.execPath, ['scripts/prepare-public.mjs'], { env: { ...process.env, IHEAR_PRIVACY_PREVIEW: '', IHEAR_PRIVACY_SOURCES: '' }, stdio: 'pipe' });
}
