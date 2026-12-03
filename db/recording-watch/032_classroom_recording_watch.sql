-- Recording watch (2026-12-04) DRAFT: what the site keeps to watch over the recordings by itself
-- (the user, 2026-12-04: 「自動重試＋異常通知＋定期檢查」, so that nobody has to check every
-- recording by hand), and to do it idempotently: Zoom delivering a notification again and several
-- schedulers running at once must never upload twice or send the same e-mail twice.
--
-- NOT a migration yet. Like db/room-channel it lives outside db/migrations on purpose: the project's
-- runner (scripts/migrate-database.mjs) applies EVERY file it finds in db/migrations that a database
-- has not recorded, so a file placed there would ride into the next run against any database,
-- production included. Only tests/recording-watch/postgres.test.mjs applies this file, to a
-- disposable local PostgreSQL. Production gets it only through the reviewed route for production
-- SQL, on the user's word.
--
-- It names no existing table (no foreign keys): a notice and a recording's marks are found by their
-- own keys. Nothing here is a person's name, an e-mail address, a link, a key or a token: a notice
-- keeps the subject and text it will be sent with (room names, times, states), so a retry sends the
-- very same e-mail; the recipients are read from the site's settings at the moment of sending.
-- Neither table needs a backup: losing them only means a notice could be sent again.

-- The e-mails the watch sends: one row per notice key, e.g. anomaly:<lesson>:<code>:<opened ms>,
-- reminder:<lesson>:<code>:<opened ms>:<n>, drive:<date>, copy:<recording>:<since ms>,
-- summary:<date>. The key is the idempotency key twice over: the table holds one row per key
-- (INSERT ... ON CONFLICT DO NOTHING, so finding a problem twice queues it once), and the same key
-- goes to the mail service, which sends a key only once within 24 hours (a send whose answer was
-- lost is retried under it). Sending is claimed like a filing job: one sender at a time under a
-- lease with a fencing number, and a sender that lost its lease changes nothing.
CREATE TABLE IF NOT EXISTS public.classroom_notices (
  key TEXT PRIMARY KEY CHECK (key ~ '^[a-z]+:[A-Za-z0-9:_.-]{1,180}$'),
  kind TEXT NOT NULL CHECK (kind IN ('anomaly', 'reminder', 'drive', 'copy', 'summary')),
  lesson_id TEXT CHECK (lesson_id IS NULL OR char_length(lesson_id) BETWEEN 1 AND 64),
  subject TEXT NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 200),
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 20000),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'dead')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  lease_owner TEXT CHECK (lease_owner IS NULL OR char_length(lease_owner) <= 80),
  lease_until TIMESTAMPTZ,
  lease_version INTEGER NOT NULL DEFAULT 0 CHECK (lease_version >= 0),
  available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- The mail service's id for the e-mail it accepted (not a delivery receipt).
  message_id TEXT CHECK (message_id IS NULL OR char_length(message_id) <= 100),
  -- What went wrong last, as a code (never the e-mail or the service's whole answer).
  error TEXT CHECK (error IS NULL OR char_length(error) <= 300),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS classroom_notices_due_idx ON public.classroom_notices (status, available_at);

-- The watch's own marks, one row per recording (its provider file id) or per site-wide check
-- (a key starting with "site:", e.g. site:drive for the last look at the Drive grant):
--   when the recording's copy in Drive was last looked at, and what was found;
--   how many automatic retries a filing that failed for a passing reason has had. Taking a retry is
--   one conditional write (auto_retries must still be the number the watch read), so of two watches
--   at once only one requeues the recording.
CREATE TABLE IF NOT EXISTS public.classroom_recording_watch (
  provider_file_id TEXT PRIMARY KEY CHECK (char_length(provider_file_id) BETWEEN 1 AND 200),
  checked_at TIMESTAMPTZ,
  copy_state TEXT CHECK (copy_state IS NULL OR copy_state IN ('present', 'missing', 'changed')),
  -- Since when the copy has been missing or changed; cleared when it is found as it should be.
  missing_since TIMESTAMPTZ,
  auto_retries INTEGER NOT NULL DEFAULT 0 CHECK (auto_retries BETWEEN 0 AND 10),
  last_auto_retry_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.classroom_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.classroom_recording_watch ENABLE ROW LEVEL SECURITY;
