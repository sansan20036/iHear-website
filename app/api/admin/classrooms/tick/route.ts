import { NextResponse } from "next/server";

import { authorizeAdminRequest } from "../../../../../lib/admin-auth";
import { classroomDrive } from "../../../../../lib/classroom-drive";
import { classroomProvider } from "../../../../../lib/classroom-provider";
import { runClassroomTick } from "../../../../../lib/classroom-service";
import { classroomStore } from "../../../../../lib/classroom-store";
import { RATE_LIMIT_POLICIES, withRateLimitHeaders } from "../../../../../lib/rate-limit";
import { NO_STORE_HEADERS } from "../../../../../lib/response-headers";

export const dynamic = "force-dynamic";

// The open overview asks the server to do its periodic work: the same tick the tutor's
// heartbeat and the cron run. It decides from stored facts only; the overview has no controls.
// Owner only and same-origin, as every admin change, but under its own allowance (R-8): the
// overview asks every 15 seconds and after each change, and that must never use up what a cancel
// or a revoke needs.
export async function POST(request: Request) {
  const access = await authorizeAdminRequest(request, { owner: true, mutation: true, rateLimit: RATE_LIMIT_POLICIES.classroomTick });
  if ("response" in access) return access.response;
  const respond = (body: unknown, status: number) => withRateLimitHeaders(NextResponse.json(body, { status, headers: NO_STORE_HEADERS }), access.decision!);
  let provider;
  let drive;
  try {
    provider = classroomProvider();
    drive = classroomDrive();
  } catch {
    return respond({ error: "The classroom is not available yet", code: "PROVIDER_UNAVAILABLE" }, 503);
  }
  try {
    const store = classroomStore();
    const summary = await runClassroomTick({ store, provider, drive, now: Date.now(), workerId: `admin-${access.principal.email}` });
    // 2026-12-03: how many lessons still have a recording on its way to Drive, so the owners' pages
    // can say so and ask before being closed (nothing else moves it while no page is open). null: not read.
    const filingOpen = await store.listOpenFilingLessonIds().then((ids) => ids.length, () => null);
    return respond({ ok: true, ...summary, filingOpen }, 200);
  } catch {
    return respond({ error: "The classroom tick did not finish; it is safe to retry" }, 503);
  }
}
