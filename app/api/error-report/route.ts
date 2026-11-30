import { NextResponse } from "next/server";

import { isSameOrigin } from "../../../lib/admin-auth";
// @ts-ignore - plain JavaScript tested with node --test.
import { ENVELOPE_MAX_BYTES, RELAY_LIMIT_PER_MINUTE, errorReportDsn, forwardAddress, relayEnvelope, reportPlace } from "../../../lib/error-report/envelope.mjs";
import { clientIp, enforceRateLimit } from "../../../lib/rate-limit";
import { NO_STORE_HEADERS } from "../../../lib/response-headers";

export const dynamic = "force-dynamic";

// 2026-11-29 (the user: try Sentry for errors): the site's own relay for error reports. A page
// sends its report here, never to Sentry itself, so the pages keep talking to this site alone
// (the CSP's connect-src 'self' stays) and Sentry never sees a student's address. The relay lets
// through only error events for this site's own Sentry project, each rebuilt from the list of
// what may leave (lib/error-report/scrub.mjs); it sends no cookie and no header of the person's.
// 404 without NEXT_PUBLIC_SENTRY_DSN. Same origin only; limited per address.
//
// A page's report always names this site as where it comes from: a browser sends Origin with
// every POST. A sender that names nothing is no page, and is refused (2026-11-30, from the
// review). This keeps out what does not even try; it is no lock, since a program can write any
// Origin it likes, as it can send straight to Sentry with the DSN every classroom page carries.
// What holds such a sender is the limit per address here, and Sentry's own limits.
export async function POST(request: Request) {
  const dsn = errorReportDsn();
  if (!dsn) return NextResponse.json({ error: "Not found" }, { status: 404, headers: NO_STORE_HEADERS });
  if (!request.headers.get("origin") || !isSameOrigin(request)) {
    return NextResponse.json({ error: "Cross-origin request blocked" }, { status: 403, headers: NO_STORE_HEADERS });
  }
  if (Number(request.headers.get("content-length") || 0) > ENVELOPE_MAX_BYTES) {
    return NextResponse.json({ error: "Too large" }, { status: 413, headers: NO_STORE_HEADERS });
  }
  const decision = await enforceRateLimit(request, { scope: "error-report", limit: RELAY_LIMIT_PER_MINUTE, windowSeconds: 60, identifier: clientIp(request) });
  if (decision.limited) return decision.response;
  const relay = relayEnvelope(new Uint8Array(await request.arrayBuffer()), dsn, reportPlace());
  if (relay.refused) {
    return NextResponse.json({ error: relay.refused }, { status: relay.refused === "TOO_LARGE" ? 413 : 400, headers: NO_STORE_HEADERS });
  }
  // Nothing in it was an error report (a session count, a client report): taken and dropped.
  if (!relay.body) return NextResponse.json({}, { headers: NO_STORE_HEADERS });
  try {
    const answer = await fetch(forwardAddress(dsn), {
      method: "POST",
      headers: { "Content-Type": "application/x-sentry-envelope" },
      body: relay.body,
      signal: AbortSignal.timeout(4000),
      cache: "no-store",
    });
    if (answer.status === 429) {
      const wait = /^\d{1,5}$/.test(answer.headers.get("retry-after") || "") ? answer.headers.get("retry-after")! : "60";
      return NextResponse.json({}, { status: 429, headers: { ...NO_STORE_HEADERS, "Retry-After": wait } });
    }
    return NextResponse.json({}, { status: answer.ok ? 200 : 502, headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({}, { status: 502, headers: NO_STORE_HEADERS });
  }
}
