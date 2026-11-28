// Two classroom switches, both OFF unless set, so the live site and the round-1 trial server
// (tools/classroom-trial, which records nothing) keep their behaviour. Only the local recording
// test (tools/classroom-recording-test) turns the first one on.

// The tutor's page reports the id of the Zoom session it joined (Video SDK getSessionInfo), and
// the server confirms the id with Zoom before using it. Without webhooks this is how the server
// learns which session to start recording in and whose recordings to collect.
export const sessionReportsEnabled = () => process.env.CLASSROOM_SESSION_REPORTS === "verify";

// Deleting the vendor's copy of a recording once P1 has stored and checked it. Off: the vendor
// keeps its copy until its own automatic deletion, and each filing records that its copy was
// kept. It stays off until the retention decisions are made and a real recording has shown that
// the vendor's sizes are byte counts.
export const vendorDeletionEnabled = () => process.env.CLASSROOM_VENDOR_DELETION === "on";

// P3-Multi (2026-11-09): whether a block's teaching rooms may be recorded at all. Off: every block
// is Classroom Only (the Lobby never records in any case). On only in local synthetic tests until
// the real Zoom checks pass and iHear approves recording in blocks; even then each block starts
// Classroom Only and an owner switches it, which re-checks everything first (18.6).
export const multiRecordingEnabled = () => process.env.CLASSROOM_MULTI_RECORDING === "on";

// Classroom 3.0 round 3 (2026-11-21): whether a fixed room's lessons may be recorded at all. Off:
// no fixed room records, whatever its own switch says. On only in local synthetic tests until Gate B
// (recording consent, the Zoom account holder's authorization, Drive sharing, a real recording test)
// is approved; even then each room starts off and the iHear teacher turns it on.
export const fixedRoomRecordingEnabled = () => process.env.CLASSROOM_FIXED_ROOM_RECORDING === "on";

// 2026-11-29 (the user's and the teacher's decision of 11/28: "a notice, no tick box"; minors need no
// prior parental consent, the sign-up form already says lessons are recorded): how a fixed room's
// recording is consented to. "notice", the default: nobody's own consent is needed; everyone is told
// at the room's door, and the recording starts once two people are in (lesson-state.mjs). "consent"
// keeps the earlier rule (Gate B, 11/22: the room's list, each student's own consent and pass), which
// only its own tests still set.
export const fixedRoomConsentMode = (): "notice" | "consent" => (process.env.CLASSROOM_FIXED_ROOM_CONSENT === "consent" ? "consent" : "notice");
export const fixedRoomNoticeOnly = () => fixedRoomConsentMode() === "notice";
