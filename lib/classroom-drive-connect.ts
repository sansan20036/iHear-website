import { NextResponse } from "next/server";

import { currentAdminPrincipal } from "./admin-auth";
import { appendAdminActivity } from "./admin-store";
import { connectOf, DRIVE_CALLBACK_PATH, DRIVE_CONNECT_COOKIE, DRIVE_RETURN_PATH, finishDriveConnect } from "./classroom-drive-grant";
import { classroomStore } from "./classroom-store";
import { enforceRateLimit, RATE_LIMIT_POLICIES } from "./rate-limit";

// 2026-11-29: Google's return from an owner's 「連接 Google Drive」, at the sign-in route's
// registered address (app/api/auth/[...nextauth]/route.js). Null when the request is not this
// connection's (no sealed connect cookie, a stale one, or Google's state does not match): Auth.js
// answers it as before. Otherwise the connection is finished for the owner signed in now (the
// same owner who pressed the button), the cookie is cleared and the owner is sent back to the
// fixed rooms page, which says how it went (?drive=connected, or the reason in lower case).
export async function driveConnectReturn(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  let connect;
  try {
    connect = connectOf(url, request.headers.get("cookie"));
  } catch {
    return null;
  }
  if (!connect) return null;
  const decision = await enforceRateLimit(request, RATE_LIMIT_POLICIES.auth);
  if (decision.limited) return decision.response;
  const principal = await currentAdminPrincipal();
  const result = await finishDriveConnect({ url, connect, principal, store: classroomStore() });
  if (principal) {
    await appendAdminActivity({
      actorEmail: principal.email, actorRole: principal.role, action: result.ok ? "classroom.drive_connected" : "classroom.drive_connect_failed", entityType: "classroom",
      entityId: "drive", changedFields: result.ok ? ["drive"] : [result.reason.toLowerCase()], entityStatus: result.ok ? "updated" : "unchanged", entityVersion: null,
    }).catch(() => null);
  }
  const back = new URL(DRIVE_RETURN_PATH, connect.origin);
  back.searchParams.set("drive", result.ok ? "connected" : result.reason.toLowerCase());
  const response = NextResponse.redirect(back, 303);
  response.cookies.set(DRIVE_CONNECT_COOKIE, "", { path: DRIVE_CALLBACK_PATH, httpOnly: true, secure: connect.origin.startsWith("https:"), sameSite: "lax", maxAge: 0 });
  response.headers.set("Cache-Control", "no-store");
  return response;
}
