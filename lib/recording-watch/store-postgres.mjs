// Recording watch (2026-12-04): the outbox and the marks in PostgreSQL (tables of
// db/recording-watch/032_classroom_recording_watch.sql). Same rules as store-memory.mjs.
// Idempotency lives in the statements themselves, so any number of watches can run at once:
//   a notice is queued with INSERT ... ON CONFLICT (key) DO NOTHING (found twice, queued once);
//   it is claimed with FOR UPDATE SKIP LOCKED under a lease with a fencing number, and settled only
//   by the sender holding that number;
//   an automatic retry is taken by one conditional write on the count the watch read.

const ms = value => (value == null ? null : new Date(value).getTime());

const fromNotice = row => ({
  key: String(row.key), kind: String(row.kind), lessonId: row.lesson_id == null ? null : String(row.lesson_id),
  subject: String(row.subject), body: String(row.body), status: String(row.status), attempts: Number(row.attempts),
  leaseOwner: row.lease_owner == null ? null : String(row.lease_owner), leaseUntil: ms(row.lease_until), leaseVersion: Number(row.lease_version),
  availableAt: ms(row.available_at), messageId: row.message_id == null ? null : String(row.message_id), error: row.error == null ? null : String(row.error),
  createdAt: ms(row.created_at), sentAt: ms(row.sent_at),
});

const fromMark = row => ({
  id: String(row.provider_file_id), checkedAt: ms(row.checked_at), copyState: row.copy_state == null ? null : String(row.copy_state),
  missingSince: ms(row.missing_since), autoRetries: Number(row.auto_retries), lastAutoRetryAt: ms(row.last_auto_retry_at),
});

export function createPostgresStore(sql) {
  return {
    kind: 'postgres',
    async existing(keys) {
      if (!keys.length) return new Set();
      const rows = await sql`SELECT key FROM public.classroom_notices WHERE key IN ${sql(keys)}`;
      return new Set(rows.map(row => String(row.key)));
    },
    async enqueue(list, now) {
      let added = 0;
      for (const notice of list) {
        const rows = await sql`
          INSERT INTO public.classroom_notices (key, kind, lesson_id, subject, body, available_at, created_at)
          VALUES (${notice.key}, ${notice.kind}, ${notice.lessonId ?? null}, ${notice.subject}, ${notice.body}, ${new Date(now)}, ${new Date(now)})
          ON CONFLICT (key) DO NOTHING
          RETURNING key
        `;
        added += rows.length;
      }
      return added;
    },
    async claim({ workerId, now, leaseMs }) {
      const [row] = await sql`
        UPDATE public.classroom_notices
        SET status = 'sending', lease_owner = ${workerId}, lease_until = ${new Date(now + leaseMs)},
            lease_version = lease_version + 1, attempts = attempts + 1, updated_at = NOW()
        WHERE key = (
          SELECT key FROM public.classroom_notices
          WHERE (status = 'pending' AND available_at <= ${new Date(now)}) OR (status = 'sending' AND lease_until <= ${new Date(now)})
          ORDER BY available_at, key COLLATE "C"
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        )
        RETURNING *
      `;
      return row ? { notice: fromNotice(row), leaseVersion: Number(row.lease_version) } : null;
    },
    async settle({ key, leaseVersion, now, status, availableAt = now, messageId = null, error = null }) {
      const rows = await sql`
        UPDATE public.classroom_notices
        SET status = ${status}, lease_owner = NULL, lease_until = NULL, error = ${error},
            sent_at = CASE WHEN ${status} = 'sent' THEN ${new Date(now)}::timestamptz ELSE sent_at END,
            message_id = CASE WHEN ${status} = 'sent' THEN ${messageId} ELSE message_id END,
            available_at = CASE WHEN ${status} = 'pending' THEN ${new Date(availableAt)}::timestamptz ELSE available_at END,
            updated_at = NOW()
        WHERE key = ${key} AND lease_version = ${leaseVersion} AND status = 'sending'
        RETURNING key
      `;
      return rows.length === 1;
    },
    async notice(key) {
      const [row] = await sql`SELECT * FROM public.classroom_notices WHERE key = ${key}`;
      return row ? fromNotice(row) : null;
    },
    async counts() {
      const out = { pending: 0, sending: 0, sent: 0, dead: 0 };
      for (const row of await sql`SELECT status, count(*)::int AS n FROM public.classroom_notices GROUP BY status`) out[String(row.status)] = Number(row.n);
      return out;
    },
    async marks(ids) {
      if (!ids.length) return new Map();
      const rows = await sql`SELECT * FROM public.classroom_recording_watch WHERE provider_file_id IN ${sql(ids)}`;
      return new Map(rows.map(row => [String(row.provider_file_id), fromMark(row)]));
    },
    async markChecked({ id, state, now }) {
      const [row] = await sql`
        INSERT INTO public.classroom_recording_watch (provider_file_id, checked_at, copy_state, missing_since, updated_at)
        VALUES (${id}, ${new Date(now)}, ${state}, ${state === 'present' ? null : new Date(now)}, NOW())
        ON CONFLICT (provider_file_id) DO UPDATE SET
          checked_at = EXCLUDED.checked_at,
          copy_state = EXCLUDED.copy_state,
          missing_since = CASE WHEN EXCLUDED.copy_state = 'present' THEN NULL
            ELSE COALESCE(public.classroom_recording_watch.missing_since, EXCLUDED.missing_since) END,
          updated_at = NOW()
        RETURNING *
      `;
      return fromMark(row);
    },
    async takeAutoRetry({ id, expected, now, minGapMs }) {
      const since = new Date(now - minGapMs);
      const rows = expected === 0
        ? await sql`
          INSERT INTO public.classroom_recording_watch (provider_file_id, auto_retries, last_auto_retry_at, updated_at)
          VALUES (${id}, 1, ${new Date(now)}, NOW())
          ON CONFLICT (provider_file_id) DO UPDATE SET
            auto_retries = public.classroom_recording_watch.auto_retries + 1,
            last_auto_retry_at = EXCLUDED.last_auto_retry_at,
            updated_at = NOW()
          WHERE public.classroom_recording_watch.auto_retries = 0
            AND (public.classroom_recording_watch.last_auto_retry_at IS NULL OR public.classroom_recording_watch.last_auto_retry_at <= ${since})
          RETURNING auto_retries
        `
        : await sql`
          UPDATE public.classroom_recording_watch
          SET auto_retries = auto_retries + 1, last_auto_retry_at = ${new Date(now)}, updated_at = NOW()
          WHERE provider_file_id = ${id} AND auto_retries = ${expected}
            AND (last_auto_retry_at IS NULL OR last_auto_retry_at <= ${since})
          RETURNING auto_retries
        `;
      return rows.length === 1;
    },
  };
}
