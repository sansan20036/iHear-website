// Marks on a shared screen (the user, 2026-12-03: Zoom's tools beside a shared screen). Zoom's own
// annotation (Video SDK 2.2.0+): a pen, a highlighter, shapes and stamps on the screen someone shares,
// drawn by the sharer and by those looking at it. Off unless set to exactly "on": the production site
// leaves it unset until a real-Zoom sitting has shown it works (whether marks reach the recording is
// not known yet).
type Env = Record<string, string | undefined>;
export const shareMarksOn = (env: Env = process.env) => env.CLASSROOM_SHARE_MARKS === "on";
