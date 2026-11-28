import { NextResponse } from "next/server";

import { isSameOrigin } from "../../../../../lib/admin-auth";
import { classroomDrive } from "../../../../../lib/classroom-drive";
import { classroomProvider } from "../../../../../lib/classroom-provider";
import { lessonDoorLimit } from "../../../../../lib/classroom-rate-limit";
import { setFixedRoomRecordingByHost } from "../../../../../lib/classroom-service";
import { classroomStore } from "../../../../../lib/classroom-store";
import { withRateLimitHeaders } from "../../../../../lib/rate-limit";
import { NO_STORE_HEADERS } from "../../../../../lib/response-headers";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ lessonId: string }> };

// 2026-11-29 (the teacher's choice: the tutor link): a fixed room's host starts or stops its recording
// from the classroom page ({ key, on }). Who asks is decided from their personal key alone, with the
// same check as entering; only someone let in with the room's tutor link may (lib/classroom-service.ts
// setFixedRoomRecordingByHost). Same origin only; 10 a minute per person.
export async function POST(request: Request, context: Context) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Cross-origin request blocked" }, { status: 403, headers: NO_STORE_HEADERS });
  const { lessonId } = await context.params;
  const body = await request.json().catch(() => ({}));
  const key = typeof body?.key === "string" ? body.key.slice(0, 200) : null;
  const decision = await lessonDoorLimit(request, { scope: "classroom-room-recording", lessonId, person: key, single: 10, perPerson: 10, perPlace: 100 });
  if (decision.limited) return decision.response;
  const respond = (result: unknown, status: number) => withRateLimitHeaders(NextResponse.json(result, { status, headers: NO_STORE_HEADERS }), decision);
  let provider;
  try {
    provider = classroomProvider();
  } catch {
    return respond({ error: "The classroom is not available yet", code: "PROVIDER_UNAVAILABLE" }, 503);
  }
  try {
    const result = await setFixedRoomRecordingByHost({ store: classroomStore(), provider, drive: classroomDrive(), lessonId, key, on: body?.on, now: Date.now() });
    return respond(result.body, result.status);
  } catch {
    return respond({ error: "The classroom is temporarily unavailable" }, 503);
  }
}
