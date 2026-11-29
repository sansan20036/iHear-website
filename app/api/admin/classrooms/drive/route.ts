import { NextResponse } from "next/server";

import { authorizeAdminRequest } from "../../../../../lib/admin-auth";
import { appendAdminActivity } from "../../../../../lib/admin-store";
import {
  DRIVE_CALLBACK_PATH, DRIVE_CONNECT_COOKIE, DriveGrantError, disconnectDrive, driveGrantView, siteDriveGrantMode, startDriveConnect,
} from "../../../../../lib/classroom-drive-grant";
import { classroomStore } from "../../../../../lib/classroom-store";
import { withRateLimitHeaders } from "../../../../../lib/rate-limit";
import { NO_STORE_HEADERS } from "../../../../../lib/response-headers";

export const dynamic = "force-dynamic";

const notFound = () => NextResponse.json({ error: "Not found" }, { status: 404, headers: NO_STORE_HEADERS });

// 2026-11-29 (「老師本人授權」): where the fixed rooms' recordings go, for owners only. GET: the
// connection as stored (never the token); ?check=1 also asks Google now (the grant, the folder, who
// can open it). Only where the site keeps its own grant (CLASSROOM_DRIVE_GRANT=site).
export async function GET(request: Request) {
  if (!siteDriveGrantMode()) return notFound();
  const access = await authorizeAdminRequest(request, { owner: true });
  if ("response" in access) return access.response;
  const check = new URL(request.url).searchParams.get("check") === "1";
  try {
    return NextResponse.json({ ok: true, drive: await driveGrantView(classroomStore(), { check }) }, { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ error: "The Drive connection is temporarily unavailable" }, { status: 503, headers: NO_STORE_HEADERS });
  }
}

// An owner's change: "connect" answers Google's address to go to (the owner's browser goes there and
// Google sends it back to the sign-in route, which finishes the connection for this owner only);
// "disconnect" revokes the grant and forgets it. Both are recorded in the admin activity log.
export async function POST(request: Request) {
  if (!siteDriveGrantMode()) return notFound();
  const access = await authorizeAdminRequest(request, { owner: true, mutation: true });
  if ("response" in access) return access.response;
  const respond = (body: unknown, status = 200) => withRateLimitHeaders(NextResponse.json(body, { status, headers: NO_STORE_HEADERS }), access.decision!);
  const input = (await request.json().catch(() => null)) as { action?: unknown } | null;
  const action = input?.action;
  const record = (name: string) => appendAdminActivity({
    actorEmail: access.principal.email, actorRole: access.principal.role, action: `classroom.drive_${name}`, entityType: "classroom",
    entityId: "drive", changedFields: ["drive"], entityStatus: "updated", entityVersion: null,
  }).then(() => true, () => false);
  if (action === "connect") {
    const origin = new URL(request.url).origin;
    let started;
    try {
      started = startDriveConnect({ origin, email: access.principal.email });
    } catch (error) {
      if (error instanceof DriveGrantError) return respond({ error: "Google Drive cannot be connected on this site", code: error.reason }, 503);
      throw error;
    }
    await record("connect_started");
    const response = respond({ ok: true, url: started.url });
    response.cookies.set(DRIVE_CONNECT_COOKIE, started.cookie, {
      path: DRIVE_CALLBACK_PATH, httpOnly: true, secure: origin.startsWith("https:"), sameSite: "lax", maxAge: started.maxAgeSeconds,
    });
    return response;
  }
  if (action === "disconnect") {
    try {
      const result = await disconnectDrive(classroomStore(), { actor: access.principal.email });
      await record("disconnected");
      return respond({ ok: true, revoked: result.revoked, drive: await driveGrantView(classroomStore()) });
    } catch {
      return respond({ error: "The Drive connection is temporarily unavailable" }, 503);
    }
  }
  return respond({ error: "Unknown action" }, 400);
}
