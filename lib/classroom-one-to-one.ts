// 2026-12-02 (the user: 「把一對一排課收起來」): the one-to-one scheduled lessons are put away unless
// CLASSROOM_ONE_TO_ONE=on. Put away means hidden, not deleted:
// - the classroom overview (/admin/classrooms) shows no form to add a lesson and no lesson list; it still
//   shows the fixed rooms' lessons and, while open, keeps their recordings going to Drive;
// - /classroom shows a signed-in tutor no list of their lessons (/api/classroom/my-lessons says so).
// The lessons, their personal links, their pages and the owner's routes stay as they are, so setting the
// switch brings the pages back. The fixed rooms do not depend on it.
type Env = Record<string, string | undefined>;

export const oneToOneShown = (env: Env = process.env) => env.CLASSROOM_ONE_TO_ONE === "on";
