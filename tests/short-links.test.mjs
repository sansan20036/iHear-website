// Short links (2026-12-10): the model's checks (names, addresses, loops), what visitors get, the
// administrators' API and the local file store. Synthetic data only; no production credentials or
// requests.
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  REFLECTION_FORM_URL,
  SHORT_LINKS_LIMITS,
  SHORT_LINKS_MAX_ENTRIES,
  SHORT_LINKS_MAX_HOPS,
  SHORT_LINKS_MAX_LINKS,
  SHORT_LINKS_MAX_LINKS_PER_ENTRY,
  SHORT_LINKS_RESERVED_SLUGS,
  builtinShortLinks,
  emptyShortLinks,
  parseShortLinksConfig,
  resolveShortLink,
  shortLinkPathCanMatch,
  shortLinksChangedFields,
} from "../lib/short-links-types";

let counter = 0;
const nextId = prefix => `${prefix}-${String(++counter).padStart(8, "0")}`;
const child = (overrides = {}) => ({
  id: nextId("link"), slug: "week-1", title: "Week 1 homework", kind: "homework", target: "https://example.org/hw1",
  description: "", enabled: true, listed: true, ...overrides,
});
const entry = (overrides = {}) => ({
  id: nextId("entry"), slug: "class-a", mode: "redirect", target: "https://example.org/form", title: "", description: "",
  enabled: true, links: [], ...overrides,
});
const config = (entries = [entry()]) => ({ schemaVersion: 1, entries });
const reason = (value, options = { forSave: true }) => {
  try { parseShortLinksConfig(value, options); return "ok"; } catch (error) { return `${error.field}:${error.code}`; }
};

describe("short links model", () => {
  test("the built-in document is /reflection to the tutors' form, unchanged by the checks", () => {
    const parsed = parseShortLinksConfig(builtinShortLinks(), { forSave: true });
    expect(parsed).toEqual(builtinShortLinks());
    expect(parsed.entries[0]).toMatchObject({ slug: "reflection", mode: "redirect", target: REFLECTION_FORM_URL, enabled: true });
    expect(parseShortLinksConfig(emptyShortLinks())).toEqual({ schemaVersion: 1, entries: [] });
  });

  test("names are trimmed and lowercased; entries come back sorted; a collection keeps no address", () => {
    const parsed = parseShortLinksConfig(config([
      entry({ slug: " Zeta " }),
      entry({ slug: "alpha", mode: "collection", title: "Alpha class", target: "https://example.org/ignored", links: [child({ slug: "Week-1" })] }),
    ]), { forSave: true });
    expect(parsed.entries.map(item => item.slug)).toEqual(["alpha", "zeta"]);
    expect(parsed.entries[0]).toMatchObject({ target: "", links: [{ slug: "week-1" }] });
  });

  test("addresses: https only, kept as entered (query and fragment), Unicode domains in their xn-- form", () => {
    const target = value => parseShortLinksConfig(config([entry({ target: value })])).entries[0].target;
    expect(target("https://docs.google.com/forms/d/e/abc/viewform?usp=pp_url&entry.1=Hello%20World#top")).toBe("https://docs.google.com/forms/d/e/abc/viewform?usp=pp_url&entry.1=Hello%20World#top");
    expect(target("https://Example.org:8443/a")).toBe("https://example.org:8443/a");
    expect(target("https://例子.測試.tw/")).toBe("https://xn--fsqu00a.xn--g6w251d.tw/");
    expect(target("https://www.youtube.com/watch?v=abc")).toBe("https://www.youtube.com/watch?v=abc");
  });

  test.each([
    ["http", "http://example.org/", "not_https"],
    ["javascript", "javascript:alert(1)", "not_https"],
    ["data", "data:text/html,<script>alert(1)</script>", "not_https"],
    ["mailto", "mailto:a@example.org", "not_https"],
    ["ftp", "ftp://example.org/file", "not_https"],
    ["relative", "/admin", "invalid_target"],
    ["protocol-relative", "//evil.example.com/", "invalid_target"],
    ["no address", "https://", "invalid_target"],
    ["spaces", "https://example.org/a b", "invalid_target"],
    ["credentials", "https://user:pass@example.org/", "credentials"],
    ["user only", "https://user@example.org/", "credentials"],
    ["IPv4", "https://127.0.0.1/", "not_public_host"],
    ["IPv4 in hex", "https://0x7f.1/", "not_public_host"],
    ["IPv4 as a number", "https://2130706433/", "not_public_host"],
    ["private IPv4", "https://10.0.0.1/", "not_public_host"],
    ["IPv6", "https://[::1]/", "not_public_host"],
    ["localhost", "https://localhost/", "not_public_host"],
    ["localhost subdomain", "https://a.localhost/", "not_public_host"],
    ["one-label name", "https://intranet/", "not_public_host"],
    [".local", "https://printer.local/", "not_public_host"],
    [".internal", "https://metadata.google.internal/", "not_public_host"],
    ["control character", "https://example.org/\u0007", "unsupported"],
    ["too long", `https://example.org/${"a".repeat(SHORT_LINKS_LIMITS.target)}`, "too_long"],
    ["empty", "  ", "required"],
  ])("refuses an address: %s", (_name, value, code) => {
    expect(reason(config([entry({ target: value })]))).toBe(`entries.0.target:${code}`);
    expect(reason(config([entry({ mode: "collection", title: "T", links: [child({ target: value })] })]))).toBe(`entries.0.links.0.target:${code}`);
  });

  test.each([
    ["a leading hyphen", "-a"], ["a trailing hyphen", "a-"], ["an underscore", "a_b"], ["a dot", "a.html"], ["a slash", "a/b"],
    ["a space", "a b"], ["Chinese", "課程"], ["an encoded slash", "a%2fb"], ["only a hyphen", "-"],
  ])("refuses a name with %s", (_name, value) => {
    expect(reason(config([entry({ slug: value })]))).toBe("entries.0.slug:invalid_slug");
    expect(reason(config([entry({ links: [child({ slug: value })] })]))).toBe("entries.0.links.0.slug:invalid_slug");
  });

  test("names: one character and 40 characters are fine, 41 are too long", () => {
    expect(reason(config([entry({ slug: "a" }), entry({ slug: "b".repeat(40) })]))).toBe("ok");
    expect(reason(config([entry({ slug: "a".repeat(41) })]))).toBe("entries.0.slug:too_long");
  });

  test("every reserved name is refused when saving, and still read from storage (never answered)", () => {
    for (const name of ["admin", "api", "academy", "classroom", "team", "about", "privacy", "assets", "favicon", "robots", "sitemap", "index", "auth-error"]) {
      expect(SHORT_LINKS_RESERVED_SLUGS.has(name)).toBe(true);
      expect(reason(config([entry({ slug: name })]))).toBe("entries.0.slug:reserved");
      expect(reason(config([entry({ slug: name.toUpperCase() })]))).toBe("entries.0.slug:reserved");
      const stored = parseShortLinksConfig(config([entry({ slug: name })]));
      expect(resolveShortLink(stored, [name])).toEqual({ kind: "none" });
    }
    // A second-level name may be anything valid: the whole path under a short link is its own.
    expect(reason(config([entry({ links: [child({ slug: "admin" })] })]))).toBe("ok");
  });

  test("duplicates: names at the first level, names within one entry, ids anywhere", () => {
    expect(reason(config([entry({ slug: "a" }), entry({ slug: "A" })]))).toBe("entries.1.slug:duplicate_slug");
    expect(reason(config([entry({ links: [child(), child()] })]))).toBe("entries.0.links.1.slug:duplicate_slug");
    expect(reason(config([entry({ slug: "a", links: [child()] }), entry({ slug: "b", links: [child()] })]))).toBe("ok");
    const shared = nextId("dup");
    expect(reason(config([entry({ slug: "a", id: shared }), entry({ slug: "b", links: [child({ id: shared })] })]))).toBe("entries.1.links.0.id:duplicate_id");
  });

  test("a collection needs a heading, a forward needs an address; unknown fields and versions are refused", () => {
    expect(reason(config([entry({ mode: "collection", title: " " })]))).toBe("entries.0.title:required");
    expect(reason(config([entry({ target: "" })]))).toBe("entries.0.target:required");
    expect(reason(config([entry({ mode: "popup" })]))).toBe("entries.0.mode:invalid_request");
    expect(reason(config([{ ...entry(), color: "red" }]))).toBe("entries.0:invalid_request");
    expect(reason(config([entry({ links: [{ ...child(), extra: 1 }] })]))).toBe("entries.0.links.0:invalid_request");
    expect(reason(config([entry({ links: [child({ kind: "quiz" })] })]))).toBe("entries.0.links.0.kind:invalid_request");
    expect(reason(config([entry({ enabled: "yes" })]))).toBe("entries.0.enabled:invalid_request");
    expect(reason({ ...config(), schemaVersion: 2 })).toBe("config:invalid_request");
    expect(reason({ ...config(), extra: true })).toBe("config:invalid_request");
    expect(reason(config([entry({ title: "a\nb" })]))).toBe("entries.0.title:single_line");
    expect(reason(config([entry({ mode: "collection", title: "T", description: "line 1\nline 2" })]))).toBe("ok");
    // Invisible marks that make text read differently from what it is are refused; emoji joiners are not.
    for (const mark of ["‮", "⁦", "⁩", "​", "‏", "﻿"]) {
      expect(reason(config([entry({ title: `Week${mark}1` })])), mark.codePointAt(0).toString(16)).toBe("entries.0.title:unsupported");
      expect(reason(config([entry({ mode: "collection", title: "T", target: "", links: [child({ description: `a${mark}b` })] })]))).toBe("entries.0.links.0.description:unsupported");
    }
    expect(reason(config([entry({ title: "Family 👨‍👩‍👧 week" })]))).toBe("ok");
  });

  test("limits: entries, links per entry, links in all, document size", () => {
    const many = Array.from({ length: SHORT_LINKS_MAX_ENTRIES + 1 }, (_, index) => entry({ slug: `e${index}` }));
    expect(reason(config(many))).toBe("entries:too_many");
    const links = count => Array.from({ length: count }, (_, index) => child({ slug: `l${index}` }));
    expect(reason(config([entry({ links: links(SHORT_LINKS_MAX_LINKS_PER_ENTRY + 1) })]))).toBe("entries.0.links:too_many");
    const spread = Array.from({ length: Math.ceil((SHORT_LINKS_MAX_LINKS + 1) / SHORT_LINKS_MAX_LINKS_PER_ENTRY) }, (_, index) => entry({ slug: `e${index}`, links: links(SHORT_LINKS_MAX_LINKS_PER_ENTRY) }));
    expect(reason(config(spread))).toBe("entries:too_many");
    const long = `https://example.org/${"p".repeat(SHORT_LINKS_LIMITS.target - 40)}`;
    const big = Array.from({ length: 6 }, (_, index) => entry({ slug: `e${index}`, target: long, links: links(SHORT_LINKS_MAX_LINKS_PER_ENTRY).map(item => ({ ...item, target: long })) }));
    expect(reason(config(big))).toBe("entries:too_large");
  });
});

describe("short links: loops", () => {
  const site = "https://ihearus.org";
  test.each([
    ["itself", [entry({ slug: "a", target: `${site}/a` })], "entries.0.target"],
    ["itself on www", [entry({ slug: "a", target: "https://www.ihearus.org/a" })], "entries.0.target"],
    ["itself with a slash", [entry({ slug: "a", target: `${site}/a/` })], "entries.0.target"],
    ["itself in capitals", [entry({ slug: "a", target: `${site}/A` })], "entries.0.target"],
    ["itself encoded", [entry({ slug: "a", target: `${site}/%61` })], "entries.0.target"],
    ["itself with a query", [entry({ slug: "a", target: `${site}/a?x=1#y` })], "entries.0.target"],
    ["itself with doubled slashes", [entry({ slug: "a", target: `${site}//a` })], "entries.0.target"],
    ["itself with a trailing dot on the host", [entry({ slug: "a", target: "https://ihearus.org./a" })], "entries.0.target"],
    ["two forwarding to each other", [entry({ slug: "a", target: `${site}/b` }), entry({ slug: "b", target: `${site}/a` })], "entries.0.target"],
    ["a link to itself", [entry({ slug: "a", links: [child({ slug: "x", target: `${site}/a/x` })] })], "entries.0.links.0.target"],
    ["an entry and its own link", [entry({ slug: "a", target: `${site}/a/x`, links: [child({ slug: "x", target: `${site}/a` })] })], "entries.0.target"],
  ])("refuses a forward back to %s", (_name, entries, field) => {
    expect(reason(config(entries))).toBe(`${field}:loop`);
  });

  test("a chain of short links is allowed up to the limit, then refused", () => {
    const chain = count => Array.from({ length: count }, (_, index) => entry({ slug: `s${index}`, target: index + 1 < count ? `${site}/s${index + 1}` : "https://example.org/end" }));
    expect(reason(config(chain(SHORT_LINKS_MAX_HOPS + 1)))).toBe("ok");
    expect(reason(config(chain(SHORT_LINKS_MAX_HOPS + 2)))).toBe("entries.0.target:too_many_hops");
  });

  test("not loops: the site's pages, a page of links, a switched-off link, another site; stored documents are not re-checked", () => {
    expect(reason(config([entry({ slug: "a", target: `${site}/about` })]))).toBe("ok");
    expect(reason(config([entry({ slug: "a", target: `${site}/b` }), entry({ slug: "b", mode: "collection", title: "B", links: [child({ target: `${site}/a` })] })]))).toBe("ok");
    expect(reason(config([entry({ slug: "a", target: `${site}/b` }), entry({ slug: "b", enabled: false, target: `${site}/a` })]))).toBe("ok");
    expect(reason(config([entry({ slug: "a", target: "https://ihearus.org.example.com/a" })]))).toBe("ok");
    expect(reason(config([entry({ slug: "a", target: `${site}/a` })]), {})).toBe("ok");
  });

  test("the host a request came to (a preview's own address) counts as the site's own", () => {
    const preview = [entry({ slug: "a", target: "https://ihear-preview.vercel.app/a" })];
    expect(reason(config(preview))).toBe("ok");
    expect(reason(config(preview), { forSave: true, siteHosts: ["ihear-preview.vercel.app"] })).toBe("entries.0.target:loop");
  });
});

describe("short links: resolution and audit", () => {
  const document = parseShortLinksConfig(config([
    entry({ slug: "form", target: "https://example.org/form" }),
    entry({
      slug: "class-a", mode: "collection", title: "Class A", target: "", links: [
        child({ slug: "week-1", target: "https://example.org/hw1" }),
        child({ slug: "hidden", target: "https://example.org/hidden", listed: false }),
        child({ slug: "off", target: "https://example.org/off", enabled: false }),
      ],
    }),
    entry({ slug: "old", enabled: false, target: "https://example.org/old", links: [child({ slug: "x" })] }),
  ]), { forSave: true });

  test("forwards, pages and nothing", () => {
    expect(resolveShortLink(document, ["form"])).toEqual({ kind: "redirect", target: "https://example.org/form" });
    expect(resolveShortLink(document, ["FORM"])).toEqual({ kind: "redirect", target: "https://example.org/form" });
    const page = resolveShortLink(document, ["class-a"]);
    expect(page.kind).toBe("collection");
    expect(page.links.map(item => item.slug)).toEqual(["week-1"]);
    expect(resolveShortLink(document, ["class-a", "Week-1"])).toEqual({ kind: "redirect", target: "https://example.org/hw1" });
    expect(resolveShortLink(document, ["class-a", "hidden"])).toEqual({ kind: "redirect", target: "https://example.org/hidden" });
    for (const path of [["class-a", "off"], ["old"], ["old", "x"], ["missing"], ["class-a", "missing"], ["class-a", "week-1", "more"], [], ["form", "x"], ["a.html"]]) {
      expect(resolveShortLink(document, path), path.join("/")).toEqual({ kind: "none" });
    }
  });

  test("names that can never match are decided without data", () => {
    expect(shortLinkPathCanMatch(["reflection"])).toBe(true);
    expect(shortLinkPathCanMatch(["a", "b"])).toBe(true);
    for (const path of [["admin"], ["About"], ["wp-login.php"], [".env"], ["a", "b", "c"], [], ["a", "b.c"]]) expect(shortLinkPathCanMatch(path), path.join("/")).toBe(false);
  });

  test("audit entries name what was created, changed, renamed, reordered and deleted", () => {
    const a = entry({ slug: "a", links: [child({ slug: "x" }), child({ slug: "y" })] });
    const b = entry({ slug: "b" });
    const before = parseShortLinksConfig(config([a, b]));
    const after = parseShortLinksConfig(config([
      { ...a, slug: "a2", links: [a.links[1], { ...a.links[0], title: "Changed" }] },
      entry({ slug: "c" }),
    ]));
    // The entry was renamed and its links reordered; link x changed; link y moved with its entry only.
    // A new link names its host; a changed address names the old and the new host (never the path or query).
    expect(shortLinksChangedFields(before, after).sort()).toEqual(["a/x>a2/x.updated", "a>a2.updated", "b.deleted", "c.created", "c.target example.org"].sort());
    const moved = parseShortLinksConfig(config([{ ...a, target: "https://forms.example.net/x?token=secret", links: [a.links[0], { ...a.links[1], target: "https://other.example.com/y" }] }, b]));
    expect(shortLinksChangedFields(before, moved)).toEqual(["a.updated", "a.target example.org -> forms.example.net", "a/y.updated", "a/y.target example.org -> other.example.com"]);
    expect(shortLinksChangedFields(before, moved).join(" ")).not.toContain("secret");
  });
});

describe("short links: what visitors get", async () => {
  vi.resetModules();
  vi.doMock("../lib/short-links-store", async original => ({ ...await original(), readShortLinksForVisitors: vi.fn() }));
  vi.doMock("../lib/public-page", async original => ({ ...await original(), servePublicPage: vi.fn(async () => new Response("public page")) }));
  const store = await import("../lib/short-links-store");
  const publicPage = await import("../lib/public-page");
  const { serveShortLink } = await import("../lib/short-links-public");
  const firstLevel = await import("../app/[publicPage]/route");
  const secondLevel = (await import("../app/[publicPage]/[sub]/page")).default;
  // What the second-level page throws for Next.js: its redirect (address and status) or its 404.
  const outcome = promise => promise.then(() => "rendered", error => String(error.digest ?? error.name));
  afterAll(() => { vi.doUnmock("../lib/short-links-store"); vi.doUnmock("../lib/public-page"); });

  const document = parseShortLinksConfig(config([
    entry({ slug: "reflection", target: REFLECTION_FORM_URL }),
    entry({ slug: "keep-query", target: "https://example.org/form?usp=pp_url&entry.1=A%20B" }),
    entry({
      slug: "class-a", mode: "collection", title: "Class <A> & \"friends\"", description: "Line 1\n<b>Line 2</b>", target: "", links: [
        child({ slug: "week-1", title: "<script>alert(1)</script>", target: "https://example.org/hw1?a=1&b=2", description: "Due \"Friday\"" }),
        child({ slug: "hidden", title: "Hidden", listed: false, target: "https://example.org/hidden" }),
        child({ slug: "video", kind: "video", title: "Video", target: "https://www.youtube.com/watch?v=abc" }),
      ],
    }),
    entry({ slug: "empty", mode: "collection", title: "Nothing yet", target: "", links: [] }),
  ]), { forSave: true });
  const get = (path, headers = {}) => new Request(`https://www.ihearus.org${path}`, { headers });
  const params = value => ({ params: Promise.resolve(value) });
  beforeEach(() => {
    vi.mocked(store.readShortLinksForVisitors).mockReset().mockResolvedValue(document);
    vi.mocked(publicPage.servePublicPage).mockClear();
  });

  test("a forward is a temporary 307, never cached, to the address as entered", async () => {
    const response = await serveShortLink(get("/reflection"), ["reflection"]);
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(REFLECTION_FORM_URL);
    expect(response.headers.get("cache-control")).toBe("private, no-store, max-age=0");
    expect(response.headers.get("vercel-cdn-cache-control")).toBe("no-store");
    expect((await serveShortLink(get("/Reflection"), ["Reflection"])).headers.get("location")).toBe(REFLECTION_FORM_URL);
  });

  test("the visitor's query is passed on after the address's own, as the old redirect did", async () => {
    expect((await serveShortLink(get("/reflection?utm_source=line"), ["reflection"])).headers.get("location")).toBe(`${REFLECTION_FORM_URL}?utm_source=line`);
    expect((await serveShortLink(get("/keep-query?x=1"), ["keep-query"])).headers.get("location")).toBe("https://example.org/form?usp=pp_url&entry.1=A%20B&x=1");
    expect((await serveShortLink(get("/class-a/week-1"), ["class-a", "week-1"])).headers.get("location")).toBe("https://example.org/hw1?a=1&b=2");
  });

  test("a page of links: escaped, only enabled and listed links, not indexed, in the visitor's language", async () => {
    const response = await serveShortLink(get("/class-a", { "accept-language": "zh-TW,zh;q=0.9" }), ["class-a"]);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("private, no-store, max-age=0");
    const html = await response.text();
    expect(html).toContain('<html lang="zh-Hant">');
    expect(html).toContain('<meta name="robots" content="noindex">');
    expect(html).toContain("Class &lt;A&gt; &amp; &quot;friends&quot;");
    expect(html).toContain("&lt;b&gt;Line 2&lt;/b&gt;");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).toContain('href="https://example.org/hw1?a=1&amp;b=2" rel="noopener noreferrer"');
    expect(html).toContain("Due &quot;Friday&quot;");
    expect(html).toContain(">作業<");
    expect(html).toContain(">影片<");
    expect(html).not.toContain("example.org/hidden");
    expect((await (await serveShortLink(get("/class-a?lang=en"), ["class-a"])).text())).toContain('<html lang="en">');
    expect((await (await serveShortLink(get("/class-a", { cookie: "ihear-lang=zhCN" }), ["class-a"])).text())).toContain(">作业<");
    expect(await (await serveShortLink(get("/empty?lang=zhTW"), ["empty"])).text()).toContain("目前還沒有連結。");
  });

  test("names that cannot be short links answer 404 without reading anything; unknown names 404", async () => {
    for (const path of [["admin"], ["wp-login.php"], ["a", "b", "c"], ["privacy"]]) {
      expect((await serveShortLink(get(`/${path.join("/")}`), path)).status).toBe(404);
    }
    expect(store.readShortLinksForVisitors).not.toHaveBeenCalled();
    expect((await serveShortLink(get("/missing"), ["missing"])).status).toBe(404);
    expect((await serveShortLink(get("/class-a/hidden-not"), ["class-a", "hidden-not"])).status).toBe(404);
  });

  test("without the saved links: /reflection still forwards; any other name is 503, never 404", async () => {
    vi.mocked(store.readShortLinksForVisitors).mockRejectedValue(new store.ShortLinksUnavailableError());
    const reflection = await serveShortLink(get("/reflection"), ["reflection"]);
    expect([reflection.status, reflection.headers.get("location")]).toEqual([307, REFLECTION_FORM_URL]);
    const other = await serveShortLink(get("/class-a"), ["class-a"]);
    expect(other.status).toBe(503);
    expect(other.headers.get("retry-after")).toBe("5");
    expect((await serveShortLink(get("/admin"), ["admin"])).status).toBe(404);
  });

  test("the routes: the site's public pages first, then a short link; two levels go to the short links", async () => {
    expect(await (await firstLevel.GET(get("/about"), params({ publicPage: "about" }))).text()).toBe("public page");
    expect(publicPage.servePublicPage).toHaveBeenCalledWith(expect.any(Request), "/about");
    const short = await firstLevel.GET(get("/reflection"), params({ publicPage: "reflection" }));
    expect(short.status).toBe(307);
    expect((await firstLevel.GET(get("/nothing-here"), params({ publicPage: "nothing-here" }))).status).toBe(404);
    expect(publicPage.servePublicPage).toHaveBeenCalledTimes(1);
    const second = (publicPage, sub, query = {}) => outcome(secondLevel({ params: Promise.resolve({ publicPage, sub }), searchParams: Promise.resolve(query) }));
    expect(await second("class-a", "week-1")).toBe("NEXT_REDIRECT;replace;https://example.org/hw1?a=1&b=2;307;");
    expect(await second("class-a", "WEEK-1", { from: "line", tag: ["a", "b c"] })).toBe("NEXT_REDIRECT;replace;https://example.org/hw1?a=1&b=2&from=line&tag=a&tag=b+c;307;");
    // A miss is the site's own "page not found", as every unknown two-level address was before.
    for (const [first, sub] of [["about", "x"], ["class-a", "hidden-not"], ["missing", "x"], ["class-a", "a.html"]]) {
      expect(await second(first, sub), `${first}/${sub}`).toBe("NEXT_HTTP_ERROR_FALLBACK;404");
    }
    vi.mocked(store.readShortLinksForVisitors).mockRejectedValue(new store.ShortLinksUnavailableError());
    expect(await second("class-a", "week-1")).toBe("ShortLinksUnavailableError");
    expect(await second("about", "x")).toBe("NEXT_HTTP_ERROR_FALLBACK;404");
  });
});

describe("short links API", async () => {
  vi.resetModules();
  vi.doMock("../auth.js", () => ({ auth: vi.fn() }));
  vi.doMock("../lib/admin-store", () => ({ findAdminAccount: vi.fn() }));
  vi.doMock("../lib/rate-limit", async original => ({ ...await original(), enforceRateLimit: vi.fn() }));
  vi.doMock("../lib/short-links-store", async original => ({ ...await original(), readShortLinks: vi.fn(), updateShortLinks: vi.fn() }));
  vi.stubEnv("AUTH_OWNER_EMAILS", "owner@example.com");
  const { auth } = await import("../auth.js");
  const { findAdminAccount } = await import("../lib/admin-store");
  const { enforceRateLimit } = await import("../lib/rate-limit");
  const store = await import("../lib/short-links-store");
  const route = await import("../app/api/short-links/route");
  afterAll(() => { vi.unstubAllEnvs(); vi.doUnmock("../auth.js"); vi.doUnmock("../lib/admin-store"); vi.doUnmock("../lib/rate-limit"); vi.doUnmock("../lib/short-links-store"); });

  const ORIGIN = "https://www.ihearus.org";
  const record = { config: builtinShortLinks(), recordVersion: 3, updatedAt: "2026-12-10T00:00:00.000Z", updatedBy: "private@example.com" };
  const body = (entries = [entry({ slug: "new-form" })]) => ({ config: config(entries), expectedVersion: 3 });
  const post = (value = body(), headers = {}) => new Request(`${ORIGIN}/api/short-links`, {
    method: "POST", headers: { Origin: ORIGIN, "Content-Type": "application/json", ...headers }, body: typeof value === "string" ? value : JSON.stringify(value),
  });
  const get = () => new Request(`${ORIGIN}/api/short-links`);
  beforeEach(() => {
    vi.mocked(auth).mockReset().mockResolvedValue({ user: { email: "owner@example.com" } });
    vi.mocked(findAdminAccount).mockReset().mockResolvedValue(null);
    vi.mocked(enforceRateLimit).mockReset().mockResolvedValue({ limited: false, result: { allowed: true, limit: 30, remaining: 29, retryAfter: 60, resetAt: "2026-12-10T00:01:00.000Z" } });
    vi.mocked(store.readShortLinks).mockReset().mockResolvedValue(record);
    vi.mocked(store.updateShortLinks).mockReset().mockImplementation(async input => ({ ...record, config: input.config, recordVersion: 4, updatedBy: input.updatedBy }));
  });
  const json = async response => ({ status: response.status, body: await response.json(), cache: response.headers.get("cache-control") });

  test("administrators read the document and version, uncached, without the editor's identity", async () => {
    const result = await json(await route.GET(get()));
    expect(result).toEqual({ status: 200, body: { config: record.config, recordVersion: 3 }, cache: "no-store" });
    expect(JSON.stringify(result.body)).not.toContain("private@example.com");
  });

  test("visitors and non-administrators can neither read nor save", async () => {
    vi.mocked(auth).mockResolvedValue(null);
    expect(await json(await route.GET(get()))).toMatchObject({ status: 401, body: { code: "SIGN_IN_REQUIRED" } });
    expect(await json(await route.POST(post()))).toMatchObject({ status: 401, body: { code: "SIGN_IN_REQUIRED" } });
    vi.mocked(auth).mockResolvedValue({ user: { email: "someone@example.com" } });
    expect(await json(await route.GET(get()))).toMatchObject({ status: 403, body: { code: "FORBIDDEN" } });
    expect((await route.POST(post())).status).toBe(403);
    vi.mocked(auth).mockResolvedValue({ user: { email: "editor@example.com" } });
    vi.mocked(findAdminAccount).mockResolvedValue({ email: "editor@example.com", role: "editor", enabled: false });
    expect((await route.GET(get())).status).toBe(403);
    expect(store.readShortLinks).not.toHaveBeenCalled();
    expect(store.updateShortLinks).not.toHaveBeenCalled();
  });

  test("an owner and an enabled editor save; the identity and role come from the session", async () => {
    expect(await json(await route.POST(post()))).toMatchObject({ status: 200, body: { ok: true, recordVersion: 4 }, cache: "no-store" });
    expect(store.updateShortLinks).toHaveBeenCalledWith(expect.objectContaining({ expectedVersion: 3, updatedBy: "owner@example.com", updatedByRole: "owner", siteHosts: ["www.ihearus.org"] }));
    vi.mocked(auth).mockResolvedValue({ user: { email: "editor@example.com" } });
    vi.mocked(findAdminAccount).mockResolvedValue({ email: "editor@example.com", role: "editor", enabled: true });
    expect((await route.POST(post())).status).toBe(200);
    expect(store.updateShortLinks).toHaveBeenLastCalledWith(expect.objectContaining({ updatedBy: "editor@example.com", updatedByRole: "editor" }));
  });

  test("a cross-site or origin-less save is refused before the session is read", async () => {
    expect((await route.POST(post(undefined, { Origin: "https://evil.example" }))).status).toBe(403);
    const noOrigin = new Request(`${ORIGIN}/api/short-links`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body()) });
    expect((await route.POST(noOrigin)).status).toBe(403);
    expect(auth).not.toHaveBeenCalled();
  });

  test("bad saves: no version 428, reserved name, loop, bad address, extra field 400, wrong type 415, too large 413", async () => {
    expect(await json(await route.POST(post({ config: config() })))).toMatchObject({ status: 428, body: { code: "SHORT_LINKS_VERSION_REQUIRED" } });
    expect(await json(await route.POST(post(body([entry({ slug: "admin" })]))))).toMatchObject({ status: 400, body: { code: "SHORT_LINKS_INVALID_INPUT", field: "entries.0.slug", reason: "reserved" } });
    expect(await json(await route.POST(post(body([entry({ slug: "a", target: "https://www.ihearus.org/a" })]))))).toMatchObject({ status: 400, body: { reason: "loop" } });
    expect(await json(await route.POST(post(body([entry({ target: "javascript:alert(1)" })]))))).toMatchObject({ status: 400, body: { field: "entries.0.target", reason: "not_https" } });
    expect((await route.POST(post({ ...body(), updatedBy: "x" }))).status).toBe(400);
    expect((await route.POST(post({ config: config(), expectedVersion: 0 }))).status).toBe(400);
    expect((await route.POST(post(undefined, { "Content-Type": "text/plain" }))).status).toBe(415);
    expect((await route.POST(post(undefined, { "Content-Length": "999999999" }))).status).toBe(413);
    expect((await route.POST(post("{not json"))).status).toBe(400);
    expect(store.updateShortLinks).not.toHaveBeenCalled();
  });

  test("the names Vercel gives this deployment count as the site's own when looking for loops", async () => {
    vi.stubEnv("VERCEL_URL", "ihear-abc123.vercel.app");
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "ihear-site.vercel.app");
    try {
      const ping = [entry({ slug: "a", target: "https://ihear-abc123.vercel.app/b" }), entry({ slug: "b", target: "https://ihearus.org/a" })];
      expect(await json(await route.POST(post(body(ping))))).toMatchObject({ status: 400, body: { reason: "loop" } });
      const pong = [entry({ slug: "a", target: "https://IHEAR-SITE.vercel.app/b/" }), entry({ slug: "b", target: "https://www.ihearus.org/a" })];
      expect(await json(await route.POST(post(body(pong))))).toMatchObject({ status: 400, body: { reason: "loop" } });
      expect(store.updateShortLinks).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test("a version conflict answers 409; a database without the row 503 with its own code", async () => {
    vi.mocked(store.updateShortLinks).mockRejectedValue(new store.ShortLinksConflictError());
    expect(await json(await route.POST(post()))).toMatchObject({ status: 409, body: { code: "SHORT_LINKS_VERSION_CONFLICT" } });
    vi.mocked(store.readShortLinks).mockRejectedValue(new store.ShortLinksNotInstalledError());
    expect(await json(await route.GET(get()))).toMatchObject({ status: 503, body: { code: "SHORT_LINKS_NOT_INSTALLED" } });
    vi.mocked(store.readShortLinks).mockRejectedValue(new Error("connection refused: postgres://secret@host"));
    const failed = await json(await route.GET(get()));
    expect(failed).toMatchObject({ status: 503, body: { code: "SHORT_LINKS_UNAVAILABLE" } });
    expect(JSON.stringify(failed.body)).not.toContain("secret");
  });

  test("other methods answer 405", async () => {
    for (const method of ["PUT", "PATCH", "DELETE", "OPTIONS"]) {
      const response = await route[method]();
      expect([response.status, response.headers.get("allow")]).toEqual([405, "GET, POST"]);
    }
  });
});

describe("short links local store", () => {
  const root = path.resolve("output", "short-links-local-tests");
  let directory;
  let store;
  beforeEach(async () => {
    await mkdir(root, { recursive: true });
    directory = await mkdtemp(path.join(root, "store-"));
    for (const key of ["POSTGRES_URL", "DATABASE_URL", "VERCEL", "NETLIFY", "CONTEXT"]) vi.stubEnv(key, "");
    vi.stubEnv("IHEAR_FORCE_FILE_STORE", "1");
    vi.stubEnv("IHEAR_TEST_DATA_DIR", directory);
    vi.resetModules();
    vi.doUnmock("../lib/short-links-store");
    store = await import("../lib/short-links-store");
    store.forgetShortLinksCache();
  });
  afterEach(async () => {
    store.forgetShortLinksCache();
    vi.unstubAllEnvs();
    const resolved = await realpath(directory);
    if (!resolved.startsWith(await realpath(root) + path.sep)) throw new Error("Refusing cleanup outside the test folder");
    await rm(resolved, { recursive: true, force: true });
  });
  const save = (entries, expectedVersion) => store.updateShortLinks({ config: config(entries), expectedVersion, updatedBy: "editor@example.com", updatedByRole: "editor" });

  test("starts with the built-in /reflection at version 1; saves increment the version and log the change", async () => {
    expect(await store.readShortLinks()).toMatchObject({ config: builtinShortLinks(), recordVersion: 1 });
    const reflection = builtinShortLinks().entries[0];
    const added = entry({ slug: "class-a" });
    expect(await save([reflection, added], 1)).toMatchObject({ recordVersion: 2, updatedBy: "editor@example.com" });
    expect(await save([reflection], 2)).toMatchObject({ recordVersion: 3 });
    const stored = JSON.parse(await readFile(path.join(directory, "short-links.json"), "utf8"));
    expect(stored.activity.map(item => [item.action, item.entityType, item.entityId, item.changedFields])).toEqual([
      ["short_links.updated", "short_link", "short_links_v1", ["class-a.created", "class-a.target example.org"]],
      ["short_links.updated", "short_link", "short_links_v1", ["class-a.deleted"]],
    ]);
  });

  test("a stale version is a conflict and changes nothing; two saves at once: exactly one wins", async () => {
    await save([entry({ slug: "a" })], 1);
    await expect(save([], 1)).rejects.toBeInstanceOf(store.ShortLinksConflictError);
    expect((await store.readShortLinks()).config.entries.map(item => item.slug)).toEqual(["a"]);
    const results = await Promise.allSettled([save([entry({ slug: "b" })], 2), save([entry({ slug: "c" })], 2)]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect((await store.readShortLinks()).recordVersion).toBe(3);
  });

  test("saving checks again: a reserved name or a loop never reaches the file", async () => {
    await expect(save([entry({ slug: "api" })], 1)).rejects.toMatchObject({ code: "reserved" });
    await expect(save([entry({ slug: "a", target: "https://ihearus.org/a" })], 1)).rejects.toMatchObject({ code: "loop" });
    expect((await store.readShortLinks()).recordVersion).toBe(1);
  });

  test("visitors: read through a short cache, a save here shows at once, the last good copy covers an outage for a while", async () => {
    const first = await store.readShortLinksForVisitors();
    expect(first.entries.map(item => item.slug)).toEqual(["reflection"]);
    await save([entry({ slug: "fresh" })], 1);
    expect((await store.readShortLinksForVisitors()).entries.map(item => item.slug)).toEqual(["fresh"]);
    await writeFile(path.join(directory, "short-links.json"), "{damaged", "utf8");
    const later = Date.now() + store.SHORT_LINKS_CACHE_MS + 1000;
    expect((await store.readShortLinksForVisitors(later)).entries.map(item => item.slug)).toEqual(["fresh"]);
    await expect(store.readShortLinksForVisitors(Date.now() + store.SHORT_LINKS_STALE_MS + 1000)).rejects.toBeInstanceOf(store.ShortLinksUnavailableError);
    await expect(store.readShortLinks()).rejects.toBeInstanceOf(store.ShortLinksUnavailableError);
  });

  test("visitors: a read that hangs gives up after the time limit, and a failure is not retried at once", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    let reads = 0;
    try {
      vi.setSystemTime(new Date("2026-12-10T00:00:00Z"));
      vi.doMock("node:fs/promises", async original => ({ ...await original(), readFile: vi.fn(() => { reads += 1; return new Promise(() => {}); }) }));
      vi.resetModules();
      const hanging = await import("../lib/short-links-store");
      hanging.forgetShortLinksCache();
      const first = expect(hanging.readShortLinksForVisitors()).rejects.toBeInstanceOf(hanging.ShortLinksUnavailableError);
      await vi.advanceTimersByTimeAsync(hanging.SHORT_LINKS_READ_TIMEOUT_MS);
      await first;
      expect(reads).toBe(1);
      // Within the pause after a failure: answered at once, without asking again.
      vi.setSystemTime(Date.now() + hanging.SHORT_LINKS_RETRY_MS - 1000);
      await expect(hanging.readShortLinksForVisitors()).rejects.toBeInstanceOf(hanging.ShortLinksUnavailableError);
      expect(reads).toBe(1);
      // After the pause, one new read.
      vi.setSystemTime(Date.now() + 2000);
      const second = expect(hanging.readShortLinksForVisitors()).rejects.toBeInstanceOf(hanging.ShortLinksUnavailableError);
      expect(reads).toBe(2);
      await vi.advanceTimersByTimeAsync(hanging.SHORT_LINKS_READ_TIMEOUT_MS);
      await second;
      hanging.forgetShortLinksCache();
    } finally {
      vi.doUnmock("node:fs/promises");
      vi.resetModules();
      vi.useRealTimers();
    }
  });

  test("a hosted deployment without a database reports unavailable, never an empty document", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.resetModules();
    const hosted = await import("../lib/short-links-store");
    hosted.forgetShortLinksCache();
    await expect(hosted.readShortLinks()).rejects.toBeInstanceOf(hosted.ShortLinksUnavailableError);
    await expect(hosted.readShortLinksForVisitors()).rejects.toBeInstanceOf(hosted.ShortLinksUnavailableError);
  });
});
