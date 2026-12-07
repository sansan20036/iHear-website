import { beforeEach, expect, test, vi } from "vitest";
vi.mock("node:fs/promises", () => ({ readFile: vi.fn() }));
vi.mock("../lib/site-media-store", () => ({ listSiteMediaAssets: vi.fn(), findSiteMediaImagePath: vi.fn() }));
vi.mock("../lib/site-media-storage", () => ({ readSiteMediaObject: vi.fn() }));
vi.mock("../lib/content-store", () => ({ readContentStore: vi.fn(), publicContentStore: value => value }));
vi.mock("../lib/impact-store", () => ({ getCurrentSiteMetrics: vi.fn(async () => null) }));
import { readFile } from "node:fs/promises";
import { GET as page } from "../app/team/route";
import { POST as legacySubmit } from "../app/api/team-access/route";
import { GET as media } from "../app/api/site-media/route";
import { GET as photo } from "../app/api/site-media/[slot]/image/route";
import { GET as content } from "../app/api/content/get/route";
import { listSiteMediaAssets, findSiteMediaImagePath } from "../lib/site-media-store";
import { readSiteMediaObject } from "../lib/site-media-storage";
import { readContentStore } from "../lib/content-store";
import { publicSiteMediaAsset } from "../lib/site-media-types";
import { servePublicPage, PUBLIC_PAGES } from "../lib/public-page";
import { PRIVACY_POLICY_APPROVED } from "../lib/privacy-policy";
import { getCurrentSiteMetrics } from "../lib/impact-store";
beforeEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  readContentStore.mockResolvedValue({ version: 3, updatedAt: "", locales: Object.fromEntries(["en", "zhHant", "zhHans"].map(locale => [locale, { pages: {}, itemUpdatedAt: {} }])) });
  getCurrentSiteMetrics.mockResolvedValue(null);
});

test.each(PUBLIC_PAGES)("%s serves current page and shared text without waiting for browser fetch", async route => {
  // The privacy policy is a draft, served only in an explicit local preview (lib/privacy-policy.ts);
  // here its rendering is checked like every other page's.
  if (route === "/privacy") vi.stubEnv("IHEAR_PRIVACY_PREVIEW", "1");
  readFile.mockResolvedValue('<html lang="en"><head></head><body><h1 data-editable-content="test.heading">Old title</h1><a href="/" data-editable-content="site.nav.about" data-editable-page="/__global__">Old navigation</a></body></html>');
  const store = await readContentStore();
  for (const locale of ["en", "zhHant", "zhHans"]) {
    store.locales[locale].pages[route] = { "test.heading": `${locale} Current title` };
    store.locales[locale].pages["/__global__"] = { "site.nav.about": `${locale} Current navigation` };
  }
  for (const [cookie, locale] of [["en", "en"], ["zhTW", "zhHant"], ["zhCN", "zhHans"]]) {
    const response = await servePublicPage(new Request(`https://www.ihearus.org${route}`, { headers: { cookie: `ihear-lang=${cookie}` } }), route);
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(html).toContain(`>${locale} Current title</h1>`);
    expect(html).toContain(`>${locale} Current navigation</a>`);
    expect(html).not.toContain("Old title");
  }
  expect(readContentStore).toHaveBeenCalledWith(route);
});

test("unknown routes cannot access files or query content", async () => {
  for (const route of ["/unknown", "/../.env", "/admin-fake"]) {
    expect((await servePublicPage(new Request("https://www.ihearus.org/"), route)).status).toBe(404);
  }
  expect(readFile).not.toHaveBeenCalled();
  expect(readContentStore).not.toHaveBeenCalled();
});

test("homepage renders authoritative metrics and never keeps old numbers after their removal", async () => {
  readFile.mockResolvedValue('<html lang="en"><head></head><body><span data-count="35" data-site-metric-value="volunteers">35</span><span data-site-metric-asof>old date</span><section data-latest-impact><h2 data-latest-impact-headline>old summary</h2></section></body></html>');
  getCurrentSiteMetrics.mockResolvedValue({ id: "current", kind: "metrics", period: "2027-01", volunteers: 41, volunteersPlus: true, students: 63, studentsPlus: true, sessions: 1299, sessionsPlus: true, countryNames: { en: "US", zhHant: "美國", zhHans: "美国" }, description: { en: "Current", zhHant: "最新", zhHans: "最新" }, updatedBy: "private@example.com" });
  const html = await (await servePublicPage(new Request("https://www.ihearus.org/"), "/")).text();
  expect(html).toContain('data-count="41"');
  expect(html).toContain('>41</span>');
  expect(html).toContain('>as of January 2027</span>');
  expect(html).toContain('41+ volunteers · 63+ students · 1,299+ sessions');
  expect(html).not.toContain("private@example.com");
  getCurrentSiteMetrics.mockResolvedValue(null);
  const removed = await (await servePublicPage(new Request("https://www.ihearus.org/"), "/")).text();
  expect(removed).toContain('>—</span>');
  expect(removed).toContain('data-latest-impact hidden');
  expect(removed).not.toContain('>35</span>');
});

test("team HTML includes published text before client requests and escapes untrusted content", async () => {
  readFile.mockResolvedValue('<html lang="en"><head></head><body><b data-editable-content="team.ts1.b">36 Active Tutors</b><h2 data-editable-content="team.roster.title">Our Tutors</h2></body></html>');
  const store = await readContentStore();
  store.locales.en.pages["/team"] = { "team.ts1.b": "40+ Active Tutors", "team.roster.title": '</script><img src=x onerror=alert(1)> $&' };
  store.locales.zhHant.pages["/team"] = { "team.ts1.b": "40+ 位活躍小老師" };
  const response = await page(new Request("https://www.ihearus.org/team"));
  const html = await response.text();
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(html).toContain('>40+ Active Tutors</b>');
  expect(html).not.toContain('>36 Active Tutors</b>');
  expect(html).toContain('&lt;/script&gt;&lt;img src=x onerror=alert(1)&gt; $&');
  expect(html).not.toContain('<img src=x');
  const seed = JSON.parse(html.match(/type="application\/json">([\s\S]*?)<\/script>/)[1]);
  expect(seed.store).toEqual(store);
  expect(seed.slots.every(slot => ["/team", "/__global__"].includes(slot.page))).toBe(true);
  const chinese = await page(new Request("https://www.ihearus.org/team", { headers: { cookie: "ihear-lang=zhTW" } }));
  expect(await chinese.text()).toContain('>40+ 位活躍小老師</b>');
  expect(readContentStore).toHaveBeenCalledWith("/team");
});
test("anonymous page entries render the roster and clear obsolete cookies", async () => {
  const html = '<html><body data-team-tutors>Current team</body></html>';
  readFile.mockResolvedValue(html);
  for (const cookie of ["", "ihear-team-access=old-pass"]) {
    const response = await page(new Request("https://www.ihearus.org/team", { headers: { cookie } }));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(html);
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(response.headers.get("x-robots-tag")).toBeNull();
  }
});
test("old form submissions redirect without password verification", async () => {
  const response = await legacySubmit(new Request("https://www.ihearus.org/api/team-access", { method: "POST" }));
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe("https://www.ihearus.org/team");
});

test("team data outage offers retry without showing historical numbers", async () => {
  readFile.mockResolvedValue('<html><head></head><body>36 Active Tutors</body></html>');
  readContentStore.mockRejectedValue(new Error("database unavailable"));
  const response = await page(new Request("https://www.ihearus.org/team"));
  expect(response.status).toBe(503);
  expect(response.headers.get("cache-control")).toContain("no-store");
  const html = await response.text();
  expect(html).toContain("Try again");
  expect(html).not.toContain("36 Active Tutors");
});
test("anonymous visitors receive team media metadata and photo bytes", async () => {
  listSiteMediaAssets.mockResolvedValue([{ slot: "team.test.avatar", recordVersion: 1, variants: [{ width: 480, pixelWidth: 480, storagePath: "team-photo" }], alt: {} }]);
  const response = await media();
  expect((await response.json()).items["team.test.avatar"].src).toContain("/api/site-media/");
  findSiteMediaImagePath.mockResolvedValue("team-photo");
  readSiteMediaObject.mockResolvedValue(Buffer.from("photo-bytes"));
  const image = await photo(new Request("https://www.ihearus.org/api/site-media/team.test.avatar/image?width=480"), { params: Promise.resolve({ slot: "team.test.avatar" }) });
  expect(image.status).toBe(200);
  expect(await image.text()).toBe("photo-bytes");
});
test("anonymous content includes current team translations", async () => {
  const current = { locales: { en: { pages: { "/team": { name: "Current name" } }, itemUpdatedAt: { "/team": { name: "timestamp" } } } } };
  readContentStore.mockResolvedValue(current);
  expect(await (await content()).json()).toEqual(current);
});

test("exact image URLs cache in the browser and CDN; legacy URLs stay fresh", async () => {
  findSiteMediaImagePath.mockResolvedValue("team-test/upload-a/480.webp");
  readSiteMediaObject.mockResolvedValue(Buffer.from("same-image"));
  const context = { params: Promise.resolve({ slot: "team.test.avatar" }) };
  const url = "https://www.ihearus.org/api/site-media/team.test.avatar/image?width=480&v=1";
  const cached = await photo(new Request(url + "&asset=team-test%2Fupload-a%2F480.webp"), context);
  expect(cached.status).toBe(200);
  expect(cached.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  expect(cached.headers.get("vercel-cdn-cache-control")).toBe("public, s-maxage=31536000");
  expect(await cached.text()).toBe("same-image");
  const legacy = await photo(new Request(url), context);
  expect(legacy.headers.get("cache-control")).toContain("no-store");
});

test("replaced or missing images never cache wrong bytes at an old URL", async () => {
  findSiteMediaImagePath.mockResolvedValue("team-test/upload-b/480.webp");
  const request = new Request("https://www.ihearus.org/api/site-media/team.test.avatar/image?width=480&v=1&asset=team-test%2Fupload-a%2F480.webp");
  const context = { params: Promise.resolve({ slot: "team.test.avatar" }) };
  const replaced = await photo(request, context);
  expect(replaced.status).toBe(404);
  expect(replaced.headers.get("cache-control")).toContain("no-store");
  expect(readSiteMediaObject).not.toHaveBeenCalled();
  findSiteMediaImagePath.mockResolvedValue(null);
  const deleted = await photo(request, context);
  expect(deleted.status).toBe(404);
  expect(deleted.headers.get("vercel-cdn-cache-control")).toBe("no-store");
});

test("recreating a slot with the same record version gets a different cache URL", () => {
  const asset = { slot: "team.test.avatar", recordVersion: 1, variants: [{ width: 480, pixelWidth: 480, storagePath: "team-test/upload-a/480.webp" }] };
  const first = publicSiteMediaAsset(asset);
  const replacement = publicSiteMediaAsset({ ...asset, variants: [{ ...asset.variants[0], storagePath: "team-test/upload-b/480.webp" }] });
  expect(first.src).not.toBe(replacement.src);
  expect(new URL(replacement.src, "https://www.ihearus.org").searchParams.get("asset")).toBe("team-test/upload-b/480.webp");
  expect(replacement.variants[0]).not.toHaveProperty("storagePath");
});

test("/privacy: a draft answers 404 without an explicit local preview (fail closed), before reading its template; an approved policy is served in production", async () => {
  // The status the server was built with (data/privacy-policy.json); tests/privacy-policy.test.mjs
  // checks both statuses on a pinned copy.
  vi.stubEnv("IHEAR_PRIVACY_PREVIEW", "");
  vi.stubEnv("VERCEL_ENV", "production");
  readFile.mockResolvedValue('<html lang="en"><head></head><body><h1 data-editable-content="test.heading">Privacy</h1></body></html>');
  const response = await servePublicPage(new Request("https://www.ihearus.org/privacy"), "/privacy");
  if (PRIVACY_POLICY_APPROVED) {
    expect(response.status).toBe(200);
    expect(readFile).toHaveBeenCalled();
  } else {
    expect(response.status).toBe(404);
    expect(readFile).not.toHaveBeenCalled();
  }
});
