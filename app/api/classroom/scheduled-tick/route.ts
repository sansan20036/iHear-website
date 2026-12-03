import { createHash, randomUUID, timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import { classroomDrive } from "../../../../lib/classroom-drive";
import { classroomProvider } from "../../../../lib/classroom-provider";
import { runClassroomTick } from "../../../../lib/classroom-service";
import { classroomStore } from "../../../../lib/classroom-store";
import { runSiteRecordingWatch } from "../../../../lib/recording-watch/run";
import { recordingWatchOn } from "../../../../lib/recording-watch/switches.mjs";
import { NO_STORE_HEADERS } from "../../../../lib/response-headers";

export const dynamic = "force-dynamic";
// The tick stops starting new work this long before the platform would stop the function.
export const maxDuration = 60;
const MARGIN_MS = 10_000;
// With the recording watch on (2026-12-04), filing leaves it this much of the call.
const WATCH_MS = 12_000;

const digest = (value: string) => createHash("sha256").update(value).digest();

// The scheduled tick. A scheduler (the database's pg_cron calling out every 5 minutes, see
// db/recording-watch/scheduler.sql) sends `Authorization: Bearer <CRON_SECRET>`; this runs the same tick as the overview and
// the tutor's heartbeat, but gives filing most of the function's time. Nothing depends on one
// call finishing: jobs are stored and leased, a recording that does not fit carries on in the
// next call, and a call that is stopped mid-way only loses its lease. Without CRON_SECRET (at
// least 32 characters) the route answers 503 and does nothing.
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET || "";
  if (secret.length < 32) return NextResponse.json({ error: "Not configured" }, { status: 503, headers: NO_STORE_HEADERS });
  const given = request.headers.get("authorization") || "";
  if (!timingSafeEqual(digest(given), digest(`Bearer ${secret}`))) {
    return NextResponse.json({ error: "Not authorized" }, { status: 401, headers: NO_STORE_HEADERS });
  }
  let provider;
  let drive;
  try {
    provider = classroomProvider();
    drive = classroomDrive();
  } catch {
    return NextResponse.json({ error: "The classroom is not available yet", code: "PROVIDER_UNAVAILABLE" }, { status: 503, headers: NO_STORE_HEADERS });
  }
  const startedAt = Date.now();
  const store = classroomStore();
  const workerId = `scheduled-${randomUUID().slice(0, 8)}`;
  const watchOn = recordingWatchOn();
  let summary: Record<string, unknown> | null = null;
  try {
    summary = await runClassroomTick({
      store,
      provider,
      drive,
      now: startedAt,
      workerId,
      maxJobs: 50,
      filingBudgetMs: maxDuration * 1000 - MARGIN_MS - (watchOn ? WATCH_MS : 0),
      filingSafetyMs: 15_000,
    });
  } catch {
    summary = null;
  }
  // The recording watch (lib/recording-watch): automatic retries, the daily look at each filed copy,
  // and the e-mails. It runs even when the tick above did not finish, so a problem is still told.
  let watch: Record<string, unknown> | null = null;
  if (watchOn) {
    try {
      watch = await runSiteRecordingWatch({ store, drive, deadline: startedAt + maxDuration * 1000 - MARGIN_MS, workerId });
    } catch {
      watch = { on: true, failed: true };
    }
  }
  if (!summary) {
    return NextResponse.json({ error: "The tick did not finish; the next one carries on", ...(watch ? { watch } : {}) }, { status: 503, headers: NO_STORE_HEADERS });
  }
  return NextResponse.json({ ok: true, ...summary, ...(watch ? { watch } : {}) }, { status: 200, headers: NO_STORE_HEADERS });
}
