import { handlers } from "../../../../auth.js";
import {
  enforceRateLimit,
  RATE_LIMIT_POLICIES,
  withRateLimitHeaders,
} from "../../../../lib/rate-limit";

// 2026-11-29: an owner's 「連接 Google Drive」 comes back from Google to this route's registered
// address. Only a return carrying the site's sealed connect cookie, with Google's state matching
// it, is the Drive connection's (lib/classroom-drive-connect.ts); every other request is Auth.js's.
export async function GET(request, context) {
  if (new URL(request.url).pathname === "/api/auth/callback/google" && (request.headers.get("cookie") || "").includes("ihear-drive-connect=")) {
    const { driveConnectReturn } = await import("../../../../lib/classroom-drive-connect");
    const answer = await driveConnectReturn(request);
    if (answer) return answer;
  }
  return handlers.GET(request, context);
}

export async function POST(request, context) {
  const decision = await enforceRateLimit(request, RATE_LIMIT_POLICIES.auth);
  if (decision.limited) return decision.response;
  return withRateLimitHeaders(await handlers.POST(request, context), decision);
}
