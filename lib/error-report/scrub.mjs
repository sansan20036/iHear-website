// 2026-11-29 (the user: try Sentry for errors, with their own account): what an error report may
// carry when it leaves this site. Plain JavaScript, used by the page (before a report is sent) and
// by the site's own relay (app/api/error-report, before it forwards one), tested with node --test.
//
// The rule is a list of what is KEPT, not of what is taken out: a field this file does not name is
// not sent. Kept: the error's type and words, where in the code it happened, the browser's own
// description of itself (User-Agent), and addresses reduced to their shape.
//   - An address keeps its site and its path with every id replaced: /classroom/:id. What stands
//     behind ? or # is never kept: a classroom's key and a ticket travel there.
//   - A long run of letters and digits anywhere in a text is replaced: keys, tickets and ids.
//   - No cookies, no headers but User-Agent, no request bodies, no user, no IP address, no clicks,
//     no console lines. A typed name or a chat line is in none of the kept fields; one quoted
//     inside an error's own words cannot be told from the words and would pass (known limit).
//     The one case where the browser or Node itself does the quoting is covered: a JSON reader
//     that names the data it could not read (JSON_DATA below).

const STATIC_FILE = /\.(?:js|mjs|cjs|css|map|json|png|jpe?g|svg|webp|gif|ico|woff2?|wasm|html)$/i;
const WORD = /^[a-z][a-z-]{0,31}$/;
const LEVELS = new Set(["fatal", "error", "warning", "info", "debug"]);
const ADDRESS_IN_TEXT = /\b(?:https?|wss?|blob|data|file):[^\s"'<>)\]]+/gi;
const SITE_PATH_IN_TEXT = /\/(?:classroom|api|admin)(?:\/[^\s"'<>?#)\]]*)?(?:[?#][^\s"'<>)\]]*)?/g;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const LONG_RUN = /[A-Za-z0-9_-]{20,}/g;
// A JSON reader quotes the data it could not read, up to some twenty characters of it. Chrome,
// Edge and Node: Unexpected token 'A', "Ann said"... is not valid JSON. Safari: JSON Parse error:
// Unexpected identifier "Ann". That data can be a stored name, a chat line or a request's body, so
// it is replaced; the one character named as the token stays (a "<" tells that a page came back
// where JSON was expected). Firefox quotes nothing.
const JSON_DATA_V8 = /(Unexpected token (?:[\s\S]{1,6}?, )?)[\s\S]*(?= is not valid JSON)/;
const JSON_DATA_SAFARI = /(JSON Parse error: Unexpected identifier )"[^"]*"/g;

export const TEXT_MAX = 600;
export const BREADCRUMBS_MAX = 30;
export const FRAMES_MAX = 50;

const cut = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);
const isObject = value => typeof value === "object" && value !== null && !Array.isArray(value);

// A path with every part that is not a plain lower-case word replaced. The site's own route words
// are all lower-case letters and hyphens; ids carry capitals or digits (ROOM-…, FR-…, a key).
// A static file's own path (a script, a picture) is kept: it names no person and no classroom.
export function maskPath(path) {
  const text = String(path || "/").split(/[?#]/)[0];
  if (text.startsWith("/_next/") || STATIC_FILE.test(text)) return cut(text, 300);
  return cut(text.split("/").map((part, index) => (index === 0 || part === "" || WORD.test(part) ? part : ":id")).join("/"), 300);
}

// An address reduced to its site and its masked path. Never the part behind ? or #, never a
// user name in it. An address of another kind (blob:, data:, an extension's) keeps only its kind.
export function scrubUrl(value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  if (/^[a-zA-Z]:[\\/]/.test(text)) return text.split(/[\\/]/).pop().split(/[?#]/)[0].slice(0, 120);
  if (/^node:[\w/.-]+$/.test(text)) return text;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(text)?.[1]?.toLowerCase();
  if (!scheme) return text.startsWith("/") ? maskPath(text) : "[address]";
  if (scheme === "file") {
    try { return `file:${maskPath(new URL(text).pathname)}`; } catch { return "file:"; }
  }
  if (!["http", "https", "ws", "wss"].includes(scheme)) return `${scheme}:`;
  try {
    const url = new URL(text);
    return `${url.protocol}//${url.host}${maskPath(url.pathname)}`;
  } catch {
    return "[address]";
  }
}

// Words (an error's message, a note): addresses inside them reduced as above, e-mail addresses and
// long runs of letters and digits replaced, and cut to a length.
export function scrubText(value, max = TEXT_MAX) {
  if (value === null || value === undefined) return "";
  const text = String(value).replace(JSON_DATA_V8, "$1[data]").replace(JSON_DATA_SAFARI, "$1[data]");
  const words = part => part
    .replace(SITE_PATH_IN_TEXT, found => maskPath(found))
    .replace(EMAIL, "[email]")
    .replace(LONG_RUN, found => (found.length >= 40 || /\d/.test(found) ? "[id]" : found));
  let out = "", from = 0;
  for (const found of text.matchAll(ADDRESS_IN_TEXT)) {
    out += words(text.slice(from, found.index)) + scrubUrl(found[0]);
    from = found.index + found[0].length;
  }
  return cut(out + words(text.slice(from)), max);
}

const frameFile = value => (typeof value === "string" && value ? scrubUrl(value) : undefined);

export function scrubFrames(frames) {
  if (!Array.isArray(frames)) return [];
  return frames.slice(-FRAMES_MAX).filter(isObject).map(frame => {
    const out = {};
    const filename = frameFile(frame.filename), absolute = frameFile(frame.abs_path);
    if (filename) out.filename = filename;
    if (absolute) out.abs_path = absolute;
    if (typeof frame.function === "string") out.function = cut(frame.function, 200);
    if (typeof frame.module === "string") out.module = cut(frame.module, 120);
    if (Number.isInteger(frame.lineno)) out.lineno = frame.lineno;
    if (Number.isInteger(frame.colno)) out.colno = frame.colno;
    if (typeof frame.in_app === "boolean") out.in_app = frame.in_app;
    return out;
  });
}

function scrubException(exception) {
  const values = Array.isArray(exception?.values) ? exception.values : [];
  return {
    values: values.slice(-5).filter(isObject).map(one => {
      const out = { type: scrubText(one.type || "Error", 100), value: scrubText(one.value) };
      if (isObject(one.mechanism)) {
        out.mechanism = { type: scrubText(one.mechanism.type || "generic", 40) };
        if (typeof one.mechanism.handled === "boolean") out.mechanism.handled = one.mechanism.handled;
      }
      const frames = scrubFrames(one.stacktrace?.frames);
      if (frames.length) out.stacktrace = { frames };
      return out;
    }),
  };
}

const NOTE_KEY = /^[a-z][a-zA-Z]{0,23}$/;

// One step on the way to an error. Kept: a move from one page to another, a request this page made
// (its method, its masked address, the answer's number) and the site's own notes ("ihear").
// Clicks, typing and console lines are dropped whole: they can carry a name or a chat line.
export function scrubBreadcrumb(crumb) {
  if (!isObject(crumb)) return null;
  const category = String(crumb.category || "");
  if (!["navigation", "fetch", "xhr", "ihear"].includes(category)) return null;
  const out = { category };
  if (Number.isFinite(crumb.timestamp)) out.timestamp = crumb.timestamp;
  if (LEVELS.has(crumb.level)) out.level = crumb.level;
  if (typeof crumb.type === "string" && WORD.test(crumb.type)) out.type = crumb.type;
  const data = isObject(crumb.data) ? crumb.data : {};
  if (category === "navigation") {
    out.data = { from: scrubUrl(data.from), to: scrubUrl(data.to) };
  } else if (category === "fetch" || category === "xhr") {
    out.data = { method: String(data.method || "GET").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 10), url: scrubUrl(data.url) };
    if (Number.isInteger(data.status_code)) out.data.status_code = data.status_code;
  } else {
    if (crumb.message !== undefined) out.message = scrubText(crumb.message, 200);
    const kept = {};
    for (const [key, value] of Object.entries(data).slice(0, 8)) {
      if (!NOTE_KEY.test(key)) continue;
      if (typeof value === "number" ? Number.isFinite(value) : typeof value === "boolean") kept[key] = value;
      else if (typeof value === "string") kept[key] = scrubText(value, 120);
    }
    if (Object.keys(kept).length) out.data = kept;
  }
  return out;
}

const TAG_KEY = /^[a-z][a-zA-Z._-]{0,31}$/;

// The whole report. `place` is what the relay knows better than the page: which site this is
// (production, preview) and which build.
export function scrubEvent(event, place = {}) {
  if (!isObject(event)) return null;
  const out = {};
  if (typeof event.event_id === "string" && /^[0-9a-f]{32}$/i.test(event.event_id)) out.event_id = event.event_id.toLowerCase();
  if (Number.isFinite(event.timestamp)) out.timestamp = event.timestamp;
  out.platform = typeof event.platform === "string" && WORD.test(event.platform) ? event.platform : "javascript";
  out.level = LEVELS.has(event.level) ? event.level : "error";
  const environment = place.environment ?? event.environment;
  if (typeof environment === "string" && WORD.test(environment)) out.environment = environment;
  const release = place.release ?? event.release;
  if (typeof release === "string" && /^[\w.@+-]{1,80}$/.test(release)) out.release = release;
  if (isObject(event.sdk)) {
    out.sdk = { name: scrubText(event.sdk.name || "", 60), version: scrubText(event.sdk.version || "", 30), settings: { infer_ip: "never" } };
  }
  if (isObject(event.exception)) out.exception = scrubException(event.exception);
  if (typeof event.message === "string") out.message = scrubText(event.message);
  else if (isObject(event.message) && typeof event.message.formatted === "string") out.message = scrubText(event.message.formatted);
  if (typeof event.transaction === "string") out.transaction = event.transaction.startsWith("/") ? maskPath(event.transaction) : scrubText(event.transaction, 100);
  if (isObject(event.tags)) {
    const tags = {};
    for (const [key, value] of Object.entries(event.tags).slice(0, 12)) {
      if (!TAG_KEY.test(key) || !["string", "number", "boolean"].includes(typeof value)) continue;
      tags[key] = scrubText(value, 80);
    }
    if (Object.keys(tags).length) out.tags = tags;
  }
  if (isObject(event.request)) {
    const request = {};
    if (event.request.url) request.url = scrubUrl(event.request.url);
    if (typeof event.request.method === "string") request.method = event.request.method.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 10);
    const agent = isObject(event.request.headers) ? event.request.headers["User-Agent"] ?? event.request.headers["user-agent"] : undefined;
    if (typeof agent === "string" && agent) request.headers = { "User-Agent": cut(agent, 300) };
    if (Object.keys(request).length) out.request = request;
  }
  const crumbs = Array.isArray(event.breadcrumbs) ? event.breadcrumbs : Array.isArray(event.breadcrumbs?.values) ? event.breadcrumbs.values : [];
  const kept = crumbs.slice(-BREADCRUMBS_MAX).map(scrubBreadcrumb).filter(Boolean);
  if (kept.length) out.breadcrumbs = kept;
  if (isObject(event.contexts?.runtime)) {
    out.contexts = { runtime: { name: scrubText(event.contexts.runtime.name || "", 30), version: scrubText(event.contexts.runtime.version || "", 30) } };
  }
  if (Array.isArray(event.fingerprint)) out.fingerprint = event.fingerprint.slice(0, 5).map(part => scrubText(part, 80));
  const images = Array.isArray(event.debug_meta?.images) ? event.debug_meta.images : [];
  const maps = images.slice(0, 80).filter(image => isObject(image) && image.type === "sourcemap" && /^[0-9a-f-]{32,36}$/i.test(String(image.debug_id || "")))
    .map(image => ({ type: "sourcemap", code_file: scrubUrl(image.code_file), debug_id: String(image.debug_id) }));
  if (maps.length) out.debug_meta = { images: maps };
  return out;
}
