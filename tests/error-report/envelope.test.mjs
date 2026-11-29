// The site's relay for error reports and the server's own reports (lib/error-report/envelope.mjs,
// lib/error-report/server.mjs). No network: Sentry is a function that remembers what it was sent.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { buildEnvelope, ENVELOPE_MAX_BYTES, errorReportDsn, forwardAddress, parseDsn, parseEnvelope, relayEnvelope, reportPlace, serverEvent, stackFrames } from "../../lib/error-report/envelope.mjs";
import { forgetServerReports, reportServerError, SERVER_REPORTS_PER_MINUTE } from "../../lib/error-report/server.mjs";

const KEY = "Zq3vX9a_BcD4eF5gH6iJ7kL8mN9oP0qR1sT2uV3wX4y";
const NAME = "Kyle Canary";
const LESSON = "ROOM-0123456789abcdef0123456789abcdef";
const DSN_TEXT ="https://0123456789abcdef0123456789abcdef@o4500000000000000.ingest.us.sentry.io/4500000000000001";
const DSN = parseDsn(DSN_TEXT);
const bytes = text => new TextEncoder().encode(text);
const lines = (...parts) => `${parts.map(part => (typeof part === "string" ? part : JSON.stringify(part))).join("\n")}\n`;
const errorEvent = (extra = {}) => ({
  event_id: "0123456789abcdef0123456789abcdef",
  platform: "javascript",
  exception: { values: [{ type: "Error", value: `join failed /classroom/ROOM-1?k=${KEY}` }] },
  user: { username: NAME },
  request: { url: `https://www.ihearus.org/classroom/ROOM-1#k=${KEY}`, cookies: { s: KEY } },
  ...extra,
});

test("ER-E1 the DSN: a Sentry address with a key and a project number, nothing else", () => {
  assert.deepEqual(DSN, {
    dsn: DSN_TEXT,
    publicKey: "0123456789abcdef0123456789abcdef",
    host: "o4500000000000000.ingest.us.sentry.io",
    projectId: "4500000000000001",
    envelopeUrl: "https://o4500000000000000.ingest.us.sentry.io/api/4500000000000001/envelope/",
  });
  for (const bad of [
    "", "   ", undefined, null, 42, "not an address",
    DSN_TEXT.replace("https:", "http:"),
    DSN_TEXT.replace("ingest.us.sentry.io", "example.com"),
    DSN_TEXT.replace("ingest.us.sentry.io", "sentry.io.example.com"),
    DSN_TEXT.replace("@", ":secret@"),
    DSN_TEXT.replace("/4500000000000001", "/abc"),
    DSN_TEXT.replace("/4500000000000001", "/1/2"),
    `${DSN_TEXT}?x=1`,
    DSN_TEXT.replace("sentry.io/", "sentry.io:8443/"),
    "https://o1.ingest.sentry.io/1",
  ]) assert.equal(parseDsn(bad), null, String(bad));
});

test("ER-E2 off without the setting; the site and build as Vercel names them", () => {
  assert.equal(errorReportDsn({}), null);
  assert.equal(errorReportDsn({ NEXT_PUBLIC_SENTRY_DSN: "" }), null);
  assert.equal(errorReportDsn({ NEXT_PUBLIC_SENTRY_DSN: DSN_TEXT }).projectId, "4500000000000001");
  assert.deepEqual(reportPlace({}), { environment: "local", release: undefined });
  assert.deepEqual(reportPlace({ VERCEL_ENV: "production", VERCEL_GIT_COMMIT_SHA: "0e87c17abc" }), { environment: "production", release: "0e87c17abc" });
  assert.deepEqual(reportPlace({ VERCEL_ENV: "something", VERCEL_GIT_COMMIT_SHA: "not a commit" }), { environment: "local", release: undefined });
});

test("ER-E3 an envelope is read with and without a payload's length", () => {
  const withLength = JSON.stringify({ a: "two\nlines" });
  const parsed = parseEnvelope(bytes(lines({ dsn: DSN_TEXT }, { type: "event" }, { message: "one" }, { type: "attachment", length: bytes(withLength).length }, withLength, { type: "session" }, { sid: "x" })));
  assert.deepEqual(parsed.header, { dsn: DSN_TEXT });
  assert.deepEqual(parsed.items.map(item => item.header.type), ["event", "attachment", "session"]);
  assert.equal(parsed.items[0].payload, JSON.stringify({ message: "one" }));
  assert.equal(parsed.items[1].payload, withLength);
});

test("ER-E4 a length counts bytes, not letters", () => {
  const payload = JSON.stringify({ message: "教室白板" });
  const parsed = parseEnvelope(bytes(lines({ dsn: DSN_TEXT }, { type: "event", length: bytes(payload).length }, payload, { type: "event" }, { message: "after" })));
  assert.equal(parsed.items[0].payload, payload);
  assert.equal(parsed.items[1].payload, JSON.stringify({ message: "after" }));
});

test("ER-E5 what is not an envelope is refused", () => {
  assert.equal(parseEnvelope(new Uint8Array()), null);
  assert.equal(parseEnvelope("text"), null);
  assert.equal(parseEnvelope(bytes("not json\n")), null);
  assert.equal(parseEnvelope(bytes("[1,2]\n")), null);
  assert.equal(parseEnvelope(bytes(lines({ dsn: DSN_TEXT }, "not json", "{}"))), null);
  assert.equal(parseEnvelope(bytes(lines({ dsn: DSN_TEXT }, { noType: true }, "{}"))), null);
  assert.equal(parseEnvelope(bytes(lines({ dsn: DSN_TEXT }, { type: "event", length: 9999 }, "{}"))), null);
  const many = [{ dsn: DSN_TEXT }];
  for (let index = 0; index < 21; index += 1) many.push({ type: "event" }, { message: "x" });
  assert.equal(parseEnvelope(bytes(lines(...many))), null);
});

test("ER-E6 the relay forwards only to this site's own project", () => {
  const other = DSN_TEXT.replace("/4500000000000001", "/4500000000000002");
  assert.deepEqual(relayEnvelope(bytes(lines({ dsn: other }, { type: "event" }, errorEvent())), DSN), { refused: "ANOTHER_PROJECT" });
  assert.deepEqual(relayEnvelope(bytes(lines({}, { type: "event" }, errorEvent())), DSN), { refused: "ANOTHER_PROJECT" });
  assert.deepEqual(relayEnvelope(bytes(lines({ dsn: DSN_TEXT.replace("0123456789abcdef0123456789abcdef", "ffffffffffffffffffffffffffffffff") }, { type: "event" }, errorEvent())), DSN), { refused: "ANOTHER_PROJECT" });
  assert.deepEqual(relayEnvelope(bytes("nonsense"), DSN), { refused: "NOT_AN_ENVELOPE" });
  assert.deepEqual(relayEnvelope(new Uint8Array(ENVELOPE_MAX_BYTES + 1), DSN), { refused: "TOO_LARGE" });
  assert.deepEqual(relayEnvelope(bytes(lines({ dsn: DSN_TEXT }, { type: "event" }, errorEvent())), null), { refused: "OFF" });
});

test("ER-E7 the relay lets only error events through, rebuilt", () => {
  const sent = bytes(lines(
    { dsn: DSN_TEXT, sdk: { name: "sentry.javascript.browser", version: "11.20.0" }, trace: { public_key: KEY }, extra: NAME },
    { type: "session" }, { sid: KEY, attrs: { ip_address: "203.0.113.9" } },
    { type: "event" }, errorEvent(),
    { type: "client_report" }, { discarded_events: [] },
    { type: "transaction" }, { transaction: `/classroom/ROOM-1?k=${KEY}`, spans: [] },
    { type: "replay_event" }, { urls: [KEY] },
    // Words a person typed into a feedback form are not an error, whatever they look like.
    { type: "feedback" }, { message: "typed by a person", exception: { values: [{ type: "Error", value: "typed by a person" }] } },
    { type: "event" }, { message: "" },
    { type: "event" }, "not json",
  ));
  const relay = relayEnvelope(sent, DSN, { environment: "preview", release: "0e87c17" }, Date.UTC(2026, 10, 29, 12));
  assert.equal(relay.kept, 1);
  assert.equal(relay.dropped, 7);
  for (const planted of [KEY, NAME, "ROOM-1", "203.0.113.9", "session", "transaction", "replay", "cookies", "typed by a person"]) assert.ok(!relay.body.includes(planted), `${planted} must not leave`);
  const forwarded = parseEnvelope(bytes(relay.body));
  assert.deepEqual(forwarded.header, { event_id: "0123456789abcdef0123456789abcdef", sent_at: "2026-11-29T12:00:00.000Z", dsn: DSN_TEXT });
  assert.equal(forwarded.items.length, 1);
  assert.deepEqual(forwarded.items[0].header, { type: "event" });
  const event = JSON.parse(forwarded.items[0].payload);
  assert.equal(event.environment, "preview");
  assert.equal(event.release, "0e87c17");
  assert.equal(event.exception.values[0].value, "join failed /classroom/:id");
  assert.deepEqual(event.request, { url: "https://www.ihearus.org/classroom/:id" });
});

test("ER-E8 nothing to forward when no item is an error; three errors at most", () => {
  assert.deepEqual(relayEnvelope(bytes(lines({ dsn: DSN_TEXT }, { type: "session" }, { sid: "x" })), DSN), { body: null, kept: 0, dropped: 1 });
  const five = [{ dsn: DSN_TEXT }];
  for (let index = 0; index < 5; index += 1) five.push({ type: "event" }, { message: `error ${index}` });
  const relay = relayEnvelope(bytes(lines(...five)), DSN);
  assert.equal(relay.kept, 3);
  assert.equal(relay.dropped, 2);
  assert.equal(parseEnvelope(bytes(relay.body)).items.length, 3);
});

test("ER-E9 a built envelope reads back", () => {
  const body = buildEnvelope([{ event_id: "a".repeat(32), message: "line one\nline two" }], DSN, 0);
  const parsed = parseEnvelope(bytes(body));
  assert.equal(parsed.header.dsn, DSN_TEXT);
  assert.equal(JSON.parse(parsed.items[0].payload).message, "line one\nline two");
});

test("ER-E10 a server stack, oldest call first", () => {
  const frames = stackFrames([
    "TypeError: boom",
    "    at inner (/var/task/.next/server/chunks/12.js:10:5)",
    "    at async outer (file:///var/task/.next/server/app/api/health/route.js:3:9)",
    "    at node:internal/process/task_queues:95:5",
    "    at /var/task/node_modules/next/dist/server/base-server.js:1:1",
    "    not a frame",
  ].join("\n"));
  assert.deepEqual(frames.map(frame => frame.function), ["<anonymous>", "<anonymous>", "async outer", "inner"]);
  assert.deepEqual(frames[3], { function: "inner", filename: "/var/task/.next/server/chunks/12.js", lineno: 10, colno: 5, in_app: true });
  assert.equal(frames[0].in_app, false);
  assert.equal(frames[1].in_app, false);
  assert.deepEqual(stackFrames(undefined), []);
});

test("ER-E11 the server's report names the route's pattern and masks the request", () => {
  const error = new TypeError(`no lesson ${LESSON} for ${KEY}`);
  error.digest = "1234567890";
  error.stack = "TypeError: x\n    at join (/var/task/.next/server/app/api/classroom/[lessonId]/join/route.js:1:2)";
  const event = serverEvent({
    error,
    request: { path: `/api/classroom/${LESSON}/join?ticket=${KEY}`, method: "POST", headers: { cookie: `s=${KEY}`, "x-forwarded-for": "203.0.113.9" } },
    context: { routerKind: "App Router", routePath: "/api/classroom/[lessonId]/join", routeType: "route", renderSource: undefined },
    place: { environment: "production", release: "0e87c17" },
    now: 1764400000000,
    id: "f".repeat(32),
  });
  const text = JSON.stringify(event);
  for (const planted of [KEY, LESSON, "203.0.113.9", "cookie"]) assert.ok(!text.includes(planted), `${planted} must not leave`);
  assert.equal(event.event_id, "f".repeat(32));
  assert.equal(event.timestamp, 1764400000);
  assert.equal(event.platform, "node");
  assert.equal(event.environment, "production");
  assert.equal(event.release, "0e87c17");
  assert.equal(event.transaction, "/api/classroom/[lessonId]/join");
  assert.deepEqual(event.request, { url: "/api/classroom/:id/join", method: "POST" });
  assert.deepEqual(event.tags, { runtime: "server", routerKind: "App Router", routeType: "route", digest: "1234567890" });
  assert.equal(event.exception.values[0].type, "TypeError");
  assert.equal(event.exception.values[0].value, "no lesson [id] for [id]");
  assert.deepEqual(event.exception.values[0].stacktrace.frames, [{ function: "join", filename: "/var/task/.next/server/app/api/classroom/[lessonId]/join/route.js", lineno: 1, colno: 2, in_app: true }]);
});

test("ER-E12 what is thrown need not be an Error", () => {
  const event = serverEvent({ error: "plain words", request: { path: "/api/health", method: "GET" }, context: {}, now: 0, id: "e".repeat(32) });
  assert.equal(event.exception.values[0].type, "Error");
  assert.equal(event.exception.values[0].value, "plain words");
  assert.equal(event.transaction, "/api/health");
  // Without the route's pattern the place is the request's address, masked.
  const unnamed = serverEvent({ error: new Error("x"), request: { path: `/api/classroom/${LESSON}/join?ticket=${KEY}`, method: "POST" }, context: {}, now: 0, id: "e".repeat(32) });
  assert.equal(unnamed.transaction, "/api/classroom/:id/join");
  assert.ok(!JSON.stringify(unnamed).includes(KEY));
});

const sentry = () => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200 }; };
  return { calls, fetchImpl };
};
const failure = { error: new Error("boom"), request: { path: "/api/health", method: "GET" }, context: { routePath: "/api/health" } };

beforeEach(() => forgetServerReports());

test("ER-E13 the server reports nothing without the setting", async () => {
  const { calls, fetchImpl } = sentry();
  assert.equal(await reportServerError(failure, { env: {}, fetchImpl }), "OFF");
  assert.equal(calls.length, 0);
});

test("ER-E14 the server sends its report to the project's own address, with nothing of the person's", async () => {
  const { calls, fetchImpl } = sentry();
  assert.equal(await reportServerError(failure, { env: { NEXT_PUBLIC_SENTRY_DSN: DSN_TEXT, VERCEL_ENV: "preview" }, fetchImpl, now: 1764400000000 }), "SENT");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, DSN.envelopeUrl);
  assert.deepEqual(calls[0].init.headers, { "Content-Type": "application/x-sentry-envelope" });
  const event = JSON.parse(parseEnvelope(bytes(calls[0].init.body)).items[0].payload);
  assert.equal(event.environment, "preview");
  assert.equal(event.exception.values[0].value, "boom");
  assert.equal(event.transaction, "/api/health");
});

test("ER-E15 one copy of the server sends five a minute at most, and again a minute later", async () => {
  const { calls, fetchImpl } = sentry();
  const env = { NEXT_PUBLIC_SENTRY_DSN: DSN_TEXT };
  const results = [];
  for (let index = 0; index < SERVER_REPORTS_PER_MINUTE + 3; index += 1) results.push(await reportServerError(failure, { env, fetchImpl, now: 1000 + index }));
  assert.deepEqual(results, ["SENT", "SENT", "SENT", "SENT", "SENT", "HELD", "HELD", "HELD"]);
  assert.equal(calls.length, SERVER_REPORTS_PER_MINUTE);
  assert.equal(await reportServerError(failure, { env, fetchImpl, now: 1000 + 60_001 + SERVER_REPORTS_PER_MINUTE }), "SENT");
});

test("ER-E16 a report that cannot be sent never throws", async () => {
  const env = { NEXT_PUBLIC_SENTRY_DSN: DSN_TEXT };
  assert.equal(await reportServerError(failure, { env, fetchImpl: async () => { throw new Error("network down"); } }), "FAILED");
  assert.equal(await reportServerError(failure, { env, fetchImpl: async () => ({ ok: false, status: 429 }) }), "REFUSED");
  assert.equal(await reportServerError({ error: undefined, request: undefined, context: undefined }, { env, fetchImpl: async () => ({ ok: true }) }), "SENT");
});

test("ER-E17 reports go to the DSN's own address; a stand-in only on this machine and never on Vercel", () => {
  const standIn = "http://127.0.0.1:3399/stand-in/envelope";
  assert.equal(forwardAddress(DSN, {}), DSN.envelopeUrl);
  assert.equal(forwardAddress(DSN, { ERROR_REPORT_STAND_IN: standIn }), standIn);
  assert.equal(forwardAddress(DSN, { ERROR_REPORT_STAND_IN: standIn, VERCEL_ENV: "" }), standIn);
  // On Vercel (any of its sites) the setting is not read at all.
  assert.equal(forwardAddress(DSN, { ERROR_REPORT_STAND_IN: standIn, VERCEL: "1" }), DSN.envelopeUrl);
  for (const where of ["production", "preview", "development"]) assert.equal(forwardAddress(DSN, { ERROR_REPORT_STAND_IN: standIn, VERCEL_ENV: where }), DSN.envelopeUrl, where);
  // Nothing but this machine, by its number.
  for (const other of [
    "https://127.0.0.1:3399/x", "http://localhost:3399/x", "http://127.0.0.1/x", "http://127.0.0.1.example.com:3399/x",
    "http://example.com:3399/x", "http://127.0.0.1:3399/x?to=https://example.com", "http://127.0.0.1:3399@example.com/x", "", 42, null,
  ]) assert.equal(forwardAddress(DSN, { ERROR_REPORT_STAND_IN: other }), DSN.envelopeUrl, String(other));
});

test("ER-E18 the server's own report follows the same rule", async () => {
  const standIn = "http://127.0.0.1:3399/stand-in/envelope";
  const here = sentry(), onVercel = sentry();
  assert.equal(await reportServerError(failure, { env: { NEXT_PUBLIC_SENTRY_DSN: DSN_TEXT, ERROR_REPORT_STAND_IN: standIn }, fetchImpl: here.fetchImpl }), "SENT");
  assert.equal(here.calls[0].url, standIn);
  assert.equal(await reportServerError(failure, { env: { NEXT_PUBLIC_SENTRY_DSN: DSN_TEXT, ERROR_REPORT_STAND_IN: standIn, VERCEL_ENV: "production" }, fetchImpl: onVercel.fetchImpl }), "SENT");
  assert.equal(onVercel.calls[0].url, DSN.envelopeUrl);
});
