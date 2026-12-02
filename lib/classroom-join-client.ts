// The classroom page's call to the protected join check (POST /api/classroom/<id>/join), used to
// enter and to reconnect. Reconnecting always asks again: the server checks the lesson, the
// roster, the person and the time window as it did at entry, and signs a new session token. The
// page never reuses the token it was given before; Zoom's lasts 30 minutes, a lesson up to 4 hours
// (R-1, 2026-11-06).

import type { ClassroomMediaAdapter, MediaRole } from "./classroom-media";

export type JoinedSession = { kind?: "sdk" | "embed"; token?: string; sessionName?: string; embedUrl?: string; recordingDisabled?: boolean; expiresAt: string };
export type JoinAnswer =
  // sessionReports: the server asks this (tutor's) page to report the vendor's session id (P1).
  // fixedRoom: a fixed room's lesson (round 3): no host, so no Zoom chat on the page.
  // displayName: a fixed room's recorded first name, shown in Zoom (the user, 2026-11-24).
  | { ok: true; provider: string; lesson: { code: string; startsAt: string; endsAt: string }; role: MediaRole; participantCode: string; session: JoinedSession | null; sessionReports?: boolean; fixedRoom?: boolean; roomHost?: boolean; displayName?: string; roomChannel?: { board: boolean; chat: boolean; turn: boolean }; shareMarks?: boolean }
  | { ok: false; code: string };
export type RejoinResult = { ok: true; session: JoinedSession } | { ok: false; code: string };

// The same request as entering: the personal key when there is one, nothing the server decides
// (role, person, token). A refusal keeps the server's code for the page's message.
export async function requestJoin(lessonId: string, joinKey: string | null, fetcher: typeof fetch = fetch): Promise<JoinAnswer> {
  try {
    const response = await fetcher(`/api/classroom/${encodeURIComponent(lessonId)}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(joinKey ? { key: joinKey } : {}),
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok && data?.ok) {
      return {
        ok: true, provider: data.provider, lesson: data.lesson, role: data.role, participantCode: data.participantCode, session: data.session ?? null,
        ...(data.sessionReports === true ? { sessionReports: true } : {}),
        ...(data.fixedRoom === true ? { fixedRoom: true } : {}),
        // 2026-11-29: this person came in with the room's tutor link (Zoom's host or a manager).
        ...(data.fixedRoom === true && data.roomHost === true ? { roomHost: true } : {}),
        ...(data.fixedRoom === true && typeof data.displayName === "string" && data.displayName ? { displayName: data.displayName } : {}),
        // Round 16: the room channel's parts the site offers (only in a fixed room, only when one is on).
        ...(data.fixedRoom === true && data.roomChannel && typeof data.roomChannel === "object"
          ? { roomChannel: { board: data.roomChannel.board === true, chat: data.roomChannel.chat === true, turn: data.roomChannel.turn === true } } : {}),
        // 2026-12-03: marks on a shared screen (Zoom's annotation), where the site offers them.
        ...(data.shareMarks === true ? { shareMarks: true } : {}),
      };
    }
    const code = response.status === 429 ? "RATE_LIMITED" : typeof data?.code === "string" ? data.code : "UNAVAILABLE";
    return { ok: false, code: code === "NOT_ON_ROSTER" && joinKey ? "NOT_ON_ROSTER_LINK" : code };
  } catch {
    return { ok: false, code: "UNAVAILABLE" };
  }
}

// Whether an answer from the room's regular check (the student's status, the tutor's report) says
// this person may no longer be in the room, and why; null otherwise (2026-11-08). The page then
// leaves the room. Only a refusal by the server counts: a slow network, a 503 or a rate limit
// never does, nor does the entry window closing (a lesson may run over). The student leaves when
// the lesson is cancelled or the personal link was revoked or replaced (LINK_REVOKED); the tutor
// when the lesson is cancelled. This relies on the page cooperating: it is not a disconnection the
// server can enforce.
// LESSON_TIME_UP (2026-11-24): a fixed room's lesson the server ended at its time.
const STUDENT_ENTRY_ENDED = new Set(["LESSON_CANCELLED", "LESSON_TIME_UP", "LESSON_NOT_FOUND", "NOT_ON_ROSTER", "IDENTITY_UNVERIFIED"]);
// P3-Multi (2026-11-09): in a block, the server no longer has this person in this room (moved,
// recalled, the block ended or cancelled, a room now recording without their consent); the
// block's page then asks where they belong. Only blocks give these codes.
const BLOCK_ENTRY_ENDED = new Set(["NOT_ASSIGNED_HERE", "BLOCK_ENDED", "BLOCK_CANCELLED", "LOBBY_NOT_OPEN", "CONSENT_REQUIRED_FOR_RECORDING_ROOM", "STAFF_NOTICE_REQUIRED_FOR_RECORDING_ROOM"]);

export function entryEndedBy(answer: { status: number; code?: unknown }, person: { role: MediaRole; hasKey: boolean }): string | null {
  if (answer.status !== 403 && answer.status !== 404) return null;
  const code = typeof answer.code === "string" ? answer.code : "";
  if (BLOCK_ENTRY_ENDED.has(code)) return code;
  if (person.role === "tutor") return code === "LESSON_CANCELLED" ? code : null;
  if (!STUDENT_ENTRY_ENDED.has(code)) return null;
  return code === "NOT_ON_ROSTER" && person.hasKey ? "LINK_REVOKED" : code;
}

// A fixed room's lesson (2026-11-23, P2): being taken out and the lesson's end are said in the room's
// own words. The one-to-one wording ("this personal link no longer works, ask iHear for a new one";
// "this lesson has been cancelled") does not fit a room whose shared link keeps working. Only the
// message changes: every decision (leaving the room, which buttons show) still uses the server's code.
const FIXED_ROOM_TAKEN_OUT_CODES = new Set(["LINK_REVOKED", "NOT_ON_ROSTER_LINK", "NOT_ON_ROSTER"]);
export function reasonShown(reason: string, fixedRoom: boolean): string {
  if (!fixedRoom) return reason;
  if (FIXED_ROOM_TAKEN_OUT_CODES.has(reason)) return "FIXED_ROOM_TAKEN_OUT";
  if (reason === "LESSON_CANCELLED") return "FIXED_ROOM_ENDED";
  if (reason === "LESSON_TIME_UP") return "FIXED_ROOM_TIME_UP";
  return reason;
}

// One reconnect per room at a time: a second press while one is running gets the same result.
const rejoining = new WeakMap<ClassroomMediaAdapter, Promise<RejoinResult>>();

// Reconnecting the room: a new answer from the join check, then the room joined with its token.
// It never joins in place of someone else (the answer must name the same person and role), and an
// answer without a token is not joined (there is no older token to fall back on).
export function rejoinRoom(
  adapter: Pick<ClassroomMediaAdapter, "join">,
  ask: () => Promise<JoinAnswer>,
  // equalTools: a fixed room (D-14), passed on to the adapter as on entering.
  room: { lessonCode: string; participantCode: string; role: MediaRole; equalTools?: boolean },
): Promise<RejoinResult> {
  const key = adapter as ClassroomMediaAdapter;
  const running = rejoining.get(key);
  if (running) return running;
  const attempt = (async (): Promise<RejoinResult> => {
    const answer = await ask();
    if (!answer.ok) return { ok: false, code: answer.code };
    if (answer.role !== room.role || answer.participantCode !== room.participantCode) return { ok: false, code: "IDENTITY_UNVERIFIED" };
    const session = answer.session;
    if (!session || !(session.token || session.embedUrl)) return { ok: false, code: "UNAVAILABLE" };
    try {
      await adapter.join({ sessionToken: session.token ?? "", sessionName: session.sessionName, embedUrl: session.embedUrl, ...room });
    } catch {
      // The adapter has told the page "failed"; the next press asks for a new token again.
      return { ok: false, code: "CONNECT_FAILED" };
    }
    return { ok: true, session };
  })().finally(() => rejoining.delete(key));
  rejoining.set(key, attempt);
  return attempt;
}
