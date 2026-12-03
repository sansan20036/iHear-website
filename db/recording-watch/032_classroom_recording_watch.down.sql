-- Recording watch (2026-12-04) DRAFT: takes the two tables of 032_classroom_recording_watch.sql away
-- again. Nothing in them needs a backup first: without them a notice could only be sent again, and
-- the recordings, their filing jobs and the problems found stay in their own tables. Not a migration;
-- see the note in the up file. Turn the watch off (CLASSROOM_RECORDING_WATCH unset) before this runs.
DROP TABLE IF EXISTS public.classroom_recording_watch;
DROP TABLE IF EXISTS public.classroom_notices;
