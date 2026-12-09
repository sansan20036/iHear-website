import { NextResponse } from "next/server";

import type { ContentLocale } from "./content-store";
import { requestContentLocale } from "./render-page-content";
import { NO_STORE_HEADERS } from "./response-headers";
import { readShortLinksForVisitors } from "./short-links-store";
import {
  builtinShortLinks,
  resolveShortLink,
  shortLinkPathCanMatch,
  type ShortLinkEntry,
  type ShortLinkItem,
  type ShortLinkKind,
  type ShortLinkResolution,
} from "./short-links-types";

// What a visitor gets at /<name> and /<name>/<link> when no route of the site answers there
// (app/[publicPage]/route.ts after the public pages; app/[publicPage]/[sub]/page.ts, a page so
// that a miss shows the site's own "page not found", as any unknown two-level address did).

const PAGE_COPY: Record<ContentLocale, {
  lang: string; empty: string; home: string; unavailable: string; retry: string; kinds: Record<ShortLinkKind, string>;
}> = {
  en: {
    lang: "en", empty: "There are no links here yet.", home: "iHear home", unavailable: "This link is temporarily unavailable. Please try again shortly.", retry: "Try again",
    kinds: { form: "Form", homework: "Assignment", video: "Video", document: "Document", other: "Link" },
  },
  zhHant: {
    lang: "zh-Hant", empty: "目前還沒有連結。", home: "iHear 首頁", unavailable: "這個連結暫時無法使用，請稍後再試。", retry: "重試",
    kinds: { form: "表單", homework: "作業", video: "影片", document: "文件", other: "連結" },
  },
  zhHans: {
    lang: "zh-Hans", empty: "目前还没有链接。", home: "iHear 首页", unavailable: "这个链接暂时无法使用，请稍后再试。", retry: "重试",
    kinds: { form: "表单", homework: "作业", video: "视频", document: "文件", other: "链接" },
  },
};
const LANGUAGE_CHOICES: Array<[ContentLocale, string, string]> = [["zhHant", "zhTW", "繁體中文"], ["zhHans", "zhCN", "简体中文"], ["en", "en", "English"]];

const escapeHtml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** The page's language: ?lang= (the switch on the page itself), else the site's usual choice. */
function pageLocale(request: Request): ContentLocale {
  const asked = new URL(request.url).searchParams.get("lang");
  const choice = LANGUAGE_CHOICES.find(([, code]) => code === asked);
  return choice ? choice[0] : requestContentLocale(request);
}

function notFound() {
  return new NextResponse("Not found", { status: 404 });
}

/**
 * Like the next.config.mjs redirect that /reflection used to be: the visitor's own query is passed
 * on after the target's (the target's own query is kept exactly as entered).
 */
export function shortLinkLocation(target: string, query: string) {
  if (!query) return target;
  const url = new URL(target);
  url.search = url.search ? `${url.search.slice(1)}&${query}` : query;
  return url.href;
}

/** A page's searchParams as a query string again (the second level is a page, not a route). */
export function queryFromSearchParams(params: Record<string, string | string[] | undefined>) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) query.append(key, item);
  }
  return query.toString();
}

function redirect(target: string, request: Request) {
  // Temporary on purpose (as /reflection always was): an address changed in the admin must never
  // be stuck in a browser or a cache.
  const location = shortLinkLocation(target, new URL(request.url).search.slice(1));
  return new NextResponse(null, { status: 307, headers: { ...NO_STORE_HEADERS, Location: location } });
}

const STYLE = `
:root{color-scheme:light;--ink:#1f2933;--muted:#5b6770;--line:#e3e7ea;--accent:#b5562b;--card:#fff;--page:#f7f5f2}
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,"Segoe UI","Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif;background:var(--page);color:var(--ink);line-height:1.6}
main{max-width:720px;margin:0 auto;padding:32px 20px 48px}
.top{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:28px;font-size:14px}
.top a{color:var(--muted);text-decoration:none}.top a:hover{text-decoration:underline}
.brand{font-weight:700;color:var(--ink)!important;font-size:16px}
.langs{display:flex;gap:10px}.langs [aria-current]{color:var(--ink);font-weight:600}
h1{font-size:clamp(24px,5vw,32px);line-height:1.25;margin:0 0 12px}
.intro{color:var(--muted);white-space:pre-line;margin:0 0 24px}
ul{list-style:none;margin:0;padding:0;display:grid;gap:12px}
li a{display:block;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px 18px;color:inherit;text-decoration:none}
li a:hover,li a:focus-visible{border-color:var(--accent);outline:none;box-shadow:0 0 0 3px rgba(181,86,43,.15)}
.kind{display:inline-block;font-size:12px;font-weight:600;color:var(--accent);background:rgba(181,86,43,.1);border-radius:999px;padding:2px 10px;margin-bottom:6px}
.title{display:block;font-size:18px;font-weight:600}
.note{display:block;color:var(--muted);font-size:14px;margin-top:2px}
.empty{color:var(--muted)}
`;

function pageShell(locale: ContentLocale, title: string, body: string, path: string) {
  const copy = PAGE_COPY[locale];
  const languages = LANGUAGE_CHOICES.map(([value, code, label]) =>
    `<a href="${escapeHtml(`${path}?lang=${code}`)}" hreflang="${PAGE_COPY[value].lang}"${value === locale ? ' aria-current="true"' : ""}>${label}</a>`).join("");
  return `<!doctype html><html lang="${copy.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<meta name="robots" content="noindex"><title>${escapeHtml(title)} · iHear</title><link rel="icon" href="/favicon.ico" sizes="any"><style>${STYLE}</style></head>`
    + `<body><main><nav class="top" aria-label="iHear"><a class="brand" href="/">${escapeHtml(copy.home)}</a><span class="langs">${languages}</span></nav>${body}</main></body></html>`;
}

/** A collection page: the entry's heading and introduction, then its enabled and listed links. */
export function renderShortLinkCollection(entry: ShortLinkEntry, links: ShortLinkItem[], locale: ContentLocale) {
  const copy = PAGE_COPY[locale];
  const items = links.map(item => `<li><a href="${escapeHtml(item.target)}" rel="noopener noreferrer" data-short-link="${escapeHtml(item.slug)}">`
    + `<span class="kind">${escapeHtml(copy.kinds[item.kind])}</span><span class="title">${escapeHtml(item.title)}</span>`
    + `${item.description ? `<span class="note">${escapeHtml(item.description)}</span>` : ""}</a></li>`).join("");
  const body = `<h1>${escapeHtml(entry.title)}</h1>${entry.description ? `<p class="intro">${escapeHtml(entry.description)}</p>` : ""}`
    + (items ? `<ul>${items}</ul>` : `<p class="empty">${escapeHtml(copy.empty)}</p>`);
  return pageShell(locale, entry.title, body, `/${entry.slug}`);
}

function unavailable(request: Request, path: string) {
  const locale = pageLocale(request);
  const copy = PAGE_COPY[locale];
  const html = pageShell(locale, "iHear", `<h1>iHear</h1><p>${escapeHtml(copy.unavailable)}</p><p><a href="${escapeHtml(path)}">${escapeHtml(copy.retry)}</a></p>`, path);
  return new NextResponse(html, { status: 503, headers: { ...NO_STORE_HEADERS, "Content-Type": "text/html; charset=utf-8", "Retry-After": "5" } });
}

/**
 * What /<first> or /<first>/<second> (already URL-decoded) leads to. Names that can never be a
 * short link (a route of the site, a file name, three levels) are decided without reading
 * anything. Without the saved links ("degraded"), only the built-in /reflection answers.
 */
export async function findShortLink(segments: string[]): Promise<{ result: ShortLinkResolution; degraded: boolean }> {
  if (!shortLinkPathCanMatch(segments)) return { result: { kind: "none" }, degraded: false };
  try { return { result: resolveShortLink(await readShortLinksForVisitors(), segments), degraded: false }; }
  catch { return { result: resolveShortLink(builtinShortLinks(), segments), degraded: true }; }
}

/** /<first>: a forward, a page of links, 404 or (without the saved links) 503. */
export async function serveShortLink(request: Request, segments: string[]) {
  const { result, degraded } = await findShortLink(segments);
  if (result.kind === "redirect") return redirect(result.target, request);
  if (result.kind === "collection") {
    return new NextResponse(renderShortLinkCollection(result.entry, result.links, pageLocale(request)), {
      headers: { ...NO_STORE_HEADERS, "Content-Type": "text/html; charset=utf-8" },
    });
  }
  // Without the saved links, a name that is not built in may still exist: say so, never "not found".
  return degraded ? unavailable(request, `/${segments.map(encodeURIComponent).join("/")}`) : notFound();
}
