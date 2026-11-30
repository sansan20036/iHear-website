// What an error report may carry when it leaves the site (lib/error-report/scrub.mjs).
import assert from "node:assert/strict";
import { test } from "node:test";

import { maskPath, scrubBreadcrumb, scrubEvent, scrubFrames, scrubText, scrubUrl } from "../../lib/error-report/scrub.mjs";

// A key as the site makes them (32 random bytes, base64url) and a name a person typed.
const KEY = "Zq3vX9a_BcD4eF5gH6iJ7kL8mN9oP0qR1sT2uV3wX4y";
const NAME = "Kyle Canary";
const ROOM = "FR-0123456789abcdef0123456789abcdef";

test("ER-S1 a path keeps its words and loses every id", () => {
  assert.equal(maskPath("/classroom/ROOM-0a1b2c3d"), "/classroom/:id");
  assert.equal(maskPath(`/classroom/r/${ROOM}`), "/classroom/r/:id");
  assert.equal(maskPath("/classroom/b/BLK-77/manage"), "/classroom/b/:id/manage");
  assert.equal(maskPath(`/api/classroom/rooms/${ROOM}/door/info`), "/api/classroom/rooms/:id/door/info");
  assert.equal(maskPath("/api/classroom/TEST-R25/room-channel"), "/api/classroom/:id/room-channel");
  assert.equal(maskPath("/classroom/device-check"), "/classroom/device-check");
  assert.equal(maskPath("/"), "/");
});

test("ER-S2 a path never keeps what stands behind ? or #", () => {
  assert.equal(maskPath(`/classroom/ROOM-1?k=${KEY}`), "/classroom/:id");
  assert.equal(maskPath(`/classroom/ROOM-1#k=${KEY}`), "/classroom/:id");
});

test("ER-S3 a static file's path is kept, without a query", () => {
  assert.equal(maskPath("/_next/static/chunks/0a1b2c3d4e5f.js?dpl=abc"), "/_next/static/chunks/0a1b2c3d4e5f.js");
  assert.equal(maskPath("/assets/site.css"), "/assets/site.css");
});

test("ER-S4 an address keeps its site and its masked path only", () => {
  assert.equal(scrubUrl(`https://www.ihearus.org/classroom/ROOM-1?k=${KEY}#k=${KEY}`), "https://www.ihearus.org/classroom/:id");
  assert.equal(scrubUrl(`https://someone:${KEY}@www.ihearus.org/classroom/ROOM-1`), "https://www.ihearus.org/classroom/:id");
  assert.equal(scrubUrl("https://source.zoom.us/videosdk/2.6.0/lib/js_media.min.js"), "https://source.zoom.us/videosdk/2.6.0/lib/js_media.min.js");
  assert.equal(scrubUrl(`/classroom/r/${ROOM}#p=${KEY}`), "/classroom/r/:id");
  assert.equal(scrubUrl("http://localhost:3356/classroom/ROOM-9"), "http://localhost:3356/classroom/:id");
});

test("ER-S5 an address of another kind keeps only its kind", () => {
  assert.equal(scrubUrl(`blob:https://www.ihearus.org/${KEY}`), "blob:");
  assert.equal(scrubUrl(`data:text/plain;base64,${KEY}`), "data:");
  assert.equal(scrubUrl("chrome-extension://abcdefgh/content.js"), "chrome-extension:");
  assert.equal(scrubUrl(`not an address ${KEY}`), "[address]");
  assert.equal(scrubUrl(""), "");
});

test("ER-S6 server file names: a local disk path keeps its file name, node's own names stay", () => {
  assert.equal(scrubUrl("C:\\Users\\someone\\project\\lib\\thing.mjs"), "thing.mjs");
  assert.equal(scrubUrl("node:internal/process/task_queues"), "node:internal/process/task_queues");
  assert.equal(scrubUrl("file:///var/task/.next/server/chunks/123.js"), "file:/var/task/.next/server/chunks/123.js");
  assert.equal(scrubUrl("/var/task/.next/server/app/api/health/route.js"), "/var/task/.next/server/app/api/health/route.js");
});

test("ER-S7 words: addresses inside them are reduced, keys, ids and e-mail addresses replaced", () => {
  assert.equal(scrubText(`Failed to load https://www.ihearus.org/api/classroom/ROOM-1/join?ticket=${KEY}`), "Failed to load https://www.ihearus.org/api/classroom/:id/join");
  assert.equal(scrubText(`could not open /classroom/r/${ROOM}#k=${KEY} today`), "could not open /classroom/r/:id today");
  assert.equal(scrubText(`bad key ${KEY}`), "bad key [id]");
  assert.equal(scrubText(`room ${ROOM} is full`), "room [id] is full");
  assert.equal(scrubText("write to someone@example.com please"), "write to [email] please");
  assert.equal(scrubText("Cannot read properties of undefined (reading 'getMediaStream')"), "Cannot read properties of undefined (reading 'getMediaStream')");
  assert.equal(scrubText("handleRoomChannelStatusChange failed"), "handleRoomChannelStatusChange failed");
  assert.ok(!scrubText(`${"x".repeat(700)}`).includes("x".repeat(601)));
  assert.equal(scrubText(null), "");
});

test("ER-S8 a letters-only run of forty or more is replaced too (a key with no digit)", () => {
  assert.equal(scrubText("AbCdEfGhIjKlMnOpQrStUvWxYzAbCdEfGhIjKlMnOpQ"), "[id]");
});

test("ER-S9 frames keep where in the code, never the code's values", () => {
  const frames = scrubFrames([{ filename: `https://www.ihearus.org/_next/static/chunks/a1.js?k=${KEY}`, function: "join", lineno: 3, colno: 9, in_app: true, vars: { name: NAME }, context_line: NAME, pre_context: [KEY] }]);
  assert.deepEqual(frames, [{ filename: "https://www.ihearus.org/_next/static/chunks/a1.js", function: "join", lineno: 3, colno: 9, in_app: true }]);
});

test("ER-S10 clicks, typing and console lines are dropped whole", () => {
  assert.equal(scrubBreadcrumb({ category: "ui.click", message: `button[aria-label="${NAME}"]` }), null);
  assert.equal(scrubBreadcrumb({ category: "ui.input", message: NAME }), null);
  assert.equal(scrubBreadcrumb({ category: "console", message: `${NAME} joined` }), null);
  assert.equal(scrubBreadcrumb({ category: "sentry.event" }), null);
  assert.equal(scrubBreadcrumb(null), null);
});

test("ER-S11 a request on the way keeps its method, its masked address and the answer's number", () => {
  const crumb = scrubBreadcrumb({ category: "fetch", type: "http", level: "warning", timestamp: 1.5, data: { method: "post", url: `/api/classroom/ROOM-1/room-channel?t=${KEY}`, status_code: 503, request_body_size: 10, body: NAME } });
  assert.deepEqual(crumb, { category: "fetch", timestamp: 1.5, level: "warning", type: "http", data: { method: "POST", url: "/api/classroom/:id/room-channel", status_code: 503 } });
  assert.deepEqual(scrubBreadcrumb({ category: "navigation", data: { from: `/classroom/r/${ROOM}#k=${KEY}`, to: "/classroom/ROOM-2" } }).data, { from: "/classroom/r/:id", to: "/classroom/:id" });
});

test("ER-S12 the site's own note keeps plain values under plain names", () => {
  const crumb = scrubBreadcrumb({ category: "ihear", message: `channel stopped for ${ROOM}`, data: { tries: 3, hidden: true, state: `asked ${KEY}`, people: [NAME], who: { name: NAME }, "bad key": 1 } });
  assert.deepEqual(crumb, { category: "ihear", message: "channel stopped for [id]", data: { tries: 3, hidden: true, state: "asked [id]" } });
});

const loaded = () => ({
  event_id: "0123456789ABCDEF0123456789abcdef",
  timestamp: 1764400000.5,
  platform: "javascript",
  level: "error",
  environment: "made-up-by-the-page",
  release: "page-says",
  server_name: NAME,
  user: { id: KEY, username: NAME, ip_address: "203.0.113.9", email: "someone@example.com" },
  extra: { name: NAME, key: KEY },
  modules: { secret: KEY },
  contexts: { state: { name: NAME }, device: { name: NAME }, runtime: { name: "node", version: "24.11.1" } },
  sdk: { name: "sentry.javascript.browser", version: "11.20.0", integrations: [NAME], settings: { infer_ip: "auto" } },
  request: {
    url: `https://www.ihearus.org/classroom/ROOM-1?k=${KEY}#k=${KEY}`,
    method: "get",
    query_string: `k=${KEY}`,
    cookies: { session: KEY },
    data: { name: NAME },
    headers: { "User-Agent": "Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X)", Cookie: `s=${KEY}`, Referer: `https://www.ihearus.org/classroom/r/${ROOM}#k=${KEY}` },
  },
  exception: { values: [{ type: "TypeError", value: `Failed to fetch /api/classroom/ROOM-1/join?ticket=${KEY}`, mechanism: { type: "onunhandledrejection", handled: false, data: { name: NAME } }, stacktrace: { frames: [{ filename: "https://www.ihearus.org/_next/static/chunks/a1.js", function: "join", lineno: 1, colno: 2, vars: { name: NAME } }] } }] },
  tags: { where: "room-channel", "bad tag": NAME, device: `tablet ${KEY}`, nested: { name: NAME } },
  breadcrumbs: [{ category: "console", message: NAME }, { category: "ui.click", message: NAME }, { category: "fetch", data: { method: "POST", url: `/api/classroom/ROOM-1/status?k=${KEY}`, status_code: 200 } }],
  transaction: `/classroom/ROOM-1?k=${KEY}`,
  fingerprint: [`{{ default }}`, KEY],
  debug_meta: { images: [{ type: "sourcemap", code_file: `https://www.ihearus.org/_next/static/chunks/a1.js?k=${KEY}`, debug_id: "0a1b2c3d-0a1b-4c3d-8e9f-0a1b2c3d4e5f" }, { type: "other", name: NAME }] },
  somethingNew: { name: NAME, key: KEY },
});

test("ER-S13 a whole report: nothing planted in a field that is not kept comes out", () => {
  const out = scrubEvent(loaded());
  const text = JSON.stringify(out);
  for (const planted of [KEY, NAME, ROOM, "203.0.113.9", "someone@example.com", "ROOM-1", "Cookie", "query_string", "somethingNew", "server_name"]) {
    assert.ok(!text.includes(planted), `${planted} must not leave`);
  }
});

test("ER-S14 a whole report: what is kept", () => {
  const out = scrubEvent(loaded());
  assert.equal(out.event_id, "0123456789abcdef0123456789abcdef");
  assert.equal(out.timestamp, 1764400000.5);
  assert.deepEqual(out.request, { url: "https://www.ihearus.org/classroom/:id", method: "GET", headers: { "User-Agent": "Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X)" } });
  assert.deepEqual(out.exception.values[0], {
    type: "TypeError",
    value: "Failed to fetch /api/classroom/:id/join",
    mechanism: { type: "onunhandledrejection", handled: false },
    stacktrace: { frames: [{ filename: "https://www.ihearus.org/_next/static/chunks/a1.js", function: "join", lineno: 1, colno: 2 }] },
  });
  assert.deepEqual(out.tags, { where: "room-channel", device: "tablet [id]" });
  assert.deepEqual(out.breadcrumbs, [{ category: "fetch", data: { method: "POST", url: "/api/classroom/:id/status", status_code: 200 } }]);
  assert.equal(out.transaction, "/classroom/:id");
  assert.deepEqual(out.sdk, { name: "sentry.javascript.browser", version: "11.20.0", settings: { infer_ip: "never" } });
  assert.deepEqual(out.contexts, { runtime: { name: "node", version: "24.11.1" } });
  assert.deepEqual(out.debug_meta, { images: [{ type: "sourcemap", code_file: "https://www.ihearus.org/_next/static/chunks/a1.js", debug_id: "0a1b2c3d-0a1b-4c3d-8e9f-0a1b2c3d4e5f" }] });
  assert.deepEqual(out.fingerprint, ["{{ default }}", "[id]"]);
  assert.equal(out.user, undefined);
});

test("ER-S15 the relay's word on which site and build this is replaces the page's", () => {
  const out = scrubEvent(loaded(), { environment: "preview", release: "0e87c17" });
  assert.equal(out.environment, "preview");
  assert.equal(out.release, "0e87c17");
  // The page's own made-up words are kept only where they have the form of one.
  assert.equal(scrubEvent(loaded()).environment, "made-up-by-the-page");
  assert.equal(scrubEvent({ ...loaded(), environment: `x ${KEY}` }).environment, undefined);
});

test("ER-S16 what is not a report is not one", () => {
  assert.equal(scrubEvent(null), null);
  assert.equal(scrubEvent("text"), null);
  assert.equal(scrubEvent([]), null);
  assert.deepEqual(scrubEvent({}), { platform: "javascript", level: "error" });
});

test("ER-S17 a JSON reader's quote of the data it could not read is replaced, its one-character token stays", () => {
  // Chrome, Edge and Node: the whole text when it is short, some ten characters each side when not.
  assert.equal(scrubText(`Unexpected token 'K', "${NAME}" is not valid JSON`), "Unexpected token 'K', [data] is not valid JSON");
  assert.equal(scrubText(`Unexpected token 'x', ...", I am ${NAME}","at":1x"... is not valid JSON`), "Unexpected token 'x', [data] is not valid JSON");
  assert.equal(scrubText(`Could not read the saved name: Unexpected token ',', "${NAME}, hello" is not valid JSON`), "Could not read the saved name: Unexpected token ',', [data] is not valid JSON");
  assert.equal(scrubText(`Unexpected token '<', "<!DOCTYPE "... is not valid JSON`), "Unexpected token '<', [data] is not valid JSON");
  // Words of the data that repeat the reader's own do not end the replacing early.
  assert.equal(scrubText(`Unexpected token 'x', "x is not valid JSON says ${NAME}" is not valid JSON`), "Unexpected token 'x', [data] is not valid JSON");
  // Safari names the word it met.
  assert.equal(scrubText('JSON Parse error: Unexpected identifier "Kyle"'), "JSON Parse error: Unexpected identifier [data]");
  // What quotes no data stays as it is.
  for (const words of ['"undefined" is not valid JSON', "Unexpected end of JSON input", "Unterminated string in JSON at position 12 (line 1 column 13)",
    "JSON Parse error: Unrecognized token '<'", "JSON.parse: unexpected character at line 1 column 1 of the JSON data"]) assert.equal(scrubText(words), words);
  // And inside a whole report.
  const event = scrubEvent({ exception: { values: [{ type: "SyntaxError", value: `Unexpected token 'K', "${NAME}" is not valid JSON` }] } });
  assert.ok(!JSON.stringify(event).includes("Kyle"));
});
