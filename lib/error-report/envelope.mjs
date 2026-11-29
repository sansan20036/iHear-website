// 2026-11-29: the parts of Sentry's envelope format this site needs, without Sentry's server
// package (it would add megabytes to every function). Plain JavaScript, tested with node --test.
//
// An envelope is lines: one JSON header, then for each item a JSON header and its payload. An
// item's header may give the payload's length in bytes; without one the payload ends at the line.
// The relay (app/api/error-report) lets through only error events ("event"), each rebuilt by
// lib/error-report/scrub.mjs, and only to the one Sentry project named by this site's own DSN.

import { maskPath, scrubEvent } from "./scrub.mjs";

export const ERROR_REPORT_PATH = "/api/error-report";
export const ENVELOPE_MAX_BYTES = 200_000;
// One page sends at most this many reports; the relay lets one address send this many a minute.
export const PAGE_REPORT_LIMIT = 10;
export const RELAY_LIMIT_PER_MINUTE = 20;

// This site's DSN, from the one setting both the pages and the server read. Without it (or with
// one that is not a Sentry address) error reporting is off everywhere.
export function parseDsn(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  let url;
  try { url = new URL(value.trim()); } catch { return null; }
  const projectId = url.pathname.replace(/^\/+|\/+$/g, "");
  if (url.protocol !== "https:" || !url.username || url.password || !/^\d{1,20}$/.test(projectId)) return null;
  if (!/^[a-f0-9]{16,64}$/i.test(url.username)) return null;
  if (url.hostname !== "sentry.io" && !url.hostname.endsWith(".sentry.io")) return null;
  if (url.port || url.search || url.hash) return null;
  return {
    dsn: `https://${url.username}@${url.hostname}/${projectId}`,
    publicKey: url.username,
    host: url.hostname,
    projectId,
    envelopeUrl: `https://${url.hostname}/api/${projectId}/envelope/`,
  };
}
export const errorReportDsn = (env = process.env) => parseDsn(env.NEXT_PUBLIC_SENTRY_DSN);

// Where the relay and the server send a report: the DSN's own address. One exception, for checks
// on a developer's own machine and never on Vercel: a stand-in on this same machine (127.0.0.1),
// so that no check ever talks to Sentry.
export function forwardAddress(dsn, env = process.env) {
  const standIn = env.ERROR_REPORT_STAND_IN;
  if (typeof standIn === "string" && !env.VERCEL && !env.VERCEL_ENV && /^http:\/\/127\.0\.0\.1:\d{2,5}\/[\w/-]*$/.test(standIn)) return standIn;
  return dsn.envelopeUrl;
}

// Which site this is, as Vercel names it; a build's commit, where Vercel gives one.
export function reportPlace(env = process.env) {
  const environment = ["production", "preview", "development"].includes(env.VERCEL_ENV) ? env.VERCEL_ENV : "local";
  const release = /^[0-9a-f]{7,40}$/.test(env.VERCEL_GIT_COMMIT_SHA || "") ? env.VERCEL_GIT_COMMIT_SHA : undefined;
  return { environment, release };
}

const decoder = new TextDecoder("utf-8", { fatal: false });
const NEWLINE = 10;

// → { header, items: [{ header, payload }] } with payloads as text, or null when it is not one.
export function parseEnvelope(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) return null;
  let at = 0;
  const line = () => {
    let end = bytes.indexOf(NEWLINE, at);
    if (end === -1) end = bytes.length;
    const text = decoder.decode(bytes.subarray(at, end));
    at = Math.min(end + 1, bytes.length);
    return text;
  };
  const json = text => {
    try {
      const value = JSON.parse(text);
      return typeof value === "object" && value !== null && !Array.isArray(value) ? value : null;
    } catch {
      return null;
    }
  };
  const header = json(line());
  if (!header) return null;
  const items = [];
  while (at < bytes.length) {
    const text = line();
    if (!text.trim()) continue;
    const itemHeader = json(text);
    if (!itemHeader || typeof itemHeader.type !== "string") return null;
    let payload;
    if (Number.isInteger(itemHeader.length) && itemHeader.length >= 0) {
      if (at + itemHeader.length > bytes.length) return null;
      payload = decoder.decode(bytes.subarray(at, at + itemHeader.length));
      at += itemHeader.length;
      if (bytes[at] === NEWLINE) at += 1;
    } else {
      payload = line();
    }
    items.push({ header: itemHeader, payload });
    if (items.length > 20) return null;
  }
  return { header, items };
}

export function buildEnvelope(events, dsn, now = Date.now()) {
  const lines = [JSON.stringify({ event_id: events[0]?.event_id, sent_at: new Date(now).toISOString(), dsn: dsn.dsn })];
  for (const event of events) lines.push(JSON.stringify({ type: "event" }), JSON.stringify(event));
  return `${lines.join("\n")}\n`;
}

// What the relay forwards for one envelope a page sent: { body, kept, dropped } or { refused }.
// Refused: not an envelope, or one that names another project than this site's.
export function relayEnvelope(bytes, dsn, place = {}, now = Date.now()) {
  if (!dsn) return { refused: "OFF" };
  if (!(bytes instanceof Uint8Array) || bytes.length > ENVELOPE_MAX_BYTES) return { refused: "TOO_LARGE" };
  const envelope = parseEnvelope(bytes);
  if (!envelope) return { refused: "NOT_AN_ENVELOPE" };
  const named = parseDsn(envelope.header.dsn);
  if (!named || named.dsn !== dsn.dsn) return { refused: "ANOTHER_PROJECT" };
  const events = [];
  let dropped = 0;
  for (const item of envelope.items) {
    let event = null;
    if (item.header.type === "event") {
      try { event = scrubEvent(JSON.parse(item.payload), place); } catch { event = null; }
    }
    // Only an error passes: a report with neither an exception nor words is not one.
    if (event && (event.exception?.values?.length || event.message)) events.push(event);
    else dropped += 1;
  }
  if (!events.length) return { body: null, kept: 0, dropped };
  return { body: buildEnvelope(events.slice(0, 3), dsn, now), kept: Math.min(events.length, 3), dropped: dropped + Math.max(0, events.length - 3) };
}

// A server error's stack ("    at name (file:line:column)"), oldest call first as Sentry wants it.
export function stackFrames(stack) {
  if (typeof stack !== "string") return [];
  const frames = [];
  for (const line of stack.split("\n")) {
    const found = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?\s*$/.exec(line);
    if (!found) continue;
    const [, name, file, lineno, colno] = found;
    frames.push({
      function: name || "<anonymous>",
      filename: file,
      lineno: Number(lineno),
      colno: Number(colno),
      in_app: !/node_modules|^node:/.test(file),
    });
    if (frames.length >= 50) break;
  }
  return frames.reverse();
}

const newId = () => globalThis.crypto.randomUUID().replace(/-/g, "");

// The report for an error the server met while answering (Next.js onRequestError). The route's own
// pattern (/api/classroom/[lessonId]/join) names the place; the request's address is masked.
export function serverEvent({ error, request, context, place = {}, now = Date.now(), id = newId() }) {
  const isError = error instanceof Error;
  const event = {
    event_id: id,
    timestamp: now / 1000,
    platform: "node",
    level: "error",
    sdk: { name: "ihear.error-report", version: "1" },
    exception: {
      values: [{
        type: isError ? error.name || "Error" : "Error",
        value: isError ? error.message : String(error),
        mechanism: { type: "onRequestError", handled: false },
        stacktrace: { frames: stackFrames(isError ? error.stack : undefined) },
      }],
    },
    tags: { runtime: "server" },
    // Which of Next.js's two server runtimes met the error ("nodejs" or "edge"). Not Node's own
    // version: reading it is not allowed in the edge build of instrumentation.ts.
    contexts: { runtime: { name: process.env.NEXT_RUNTIME || "nodejs", version: "" } },
  };
  for (const key of ["routerKind", "routeType", "renderSource"]) {
    if (typeof context?.[key] === "string") event.tags[key] = context[key];
  }
  if (isError && typeof error.digest === "string") event.tags.digest = error.digest;
  const route = typeof context?.routePath === "string" && context.routePath ? context.routePath.slice(0, 200) : undefined;
  const path = typeof request?.path === "string" ? maskPath(request.path) : undefined;
  const scrubbed = scrubEvent({ ...event, request: { url: path, method: request?.method } }, place);
  // The pattern has brackets, which the masking would turn into ids: it is set after it.
  if (route && /^\/[\w\-./[\]()@]*$/.test(route)) scrubbed.transaction = route;
  else if (path) scrubbed.transaction = path;
  return scrubbed;
}
