// 2026-11-29: an error the server met while answering, sent to Sentry by the server itself (no
// Sentry package on the server). Called from instrumentation.ts (Next.js onRequestError). Off
// without NEXT_PUBLIC_SENTRY_DSN. It never throws and never waits long: the answer to the person
// matters more than the report.

import { buildEnvelope, errorReportDsn, forwardAddress, reportPlace, serverEvent } from "./envelope.mjs";

// One running copy of the server sends at most this many a minute: a broken database makes every
// request fail alike, and one report of it is as good as a thousand.
export const SERVER_REPORTS_PER_MINUTE = 5;
const recent = [];
export const forgetServerReports = () => { recent.length = 0; };

// → "OFF" | "HELD" | "SENT" | "REFUSED" | "FAILED"
export async function reportServerError({ error, request, context }, { env = process.env, fetchImpl = globalThis.fetch, now = Date.now() } = {}) {
  try {
    const dsn = errorReportDsn(env);
    if (!dsn) return "OFF";
    while (recent.length && recent[0] <= now - 60_000) recent.shift();
    if (recent.length >= SERVER_REPORTS_PER_MINUTE) return "HELD";
    recent.push(now);
    const event = serverEvent({ error, request, context, place: reportPlace(env), now });
    const answer = await fetchImpl(forwardAddress(dsn, env), {
      method: "POST",
      headers: { "Content-Type": "application/x-sentry-envelope" },
      body: buildEnvelope([event], dsn, now),
      signal: AbortSignal.timeout(1500),
      cache: "no-store",
    });
    return answer.ok ? "SENT" : "REFUSED";
  } catch {
    return "FAILED";
  }
}
