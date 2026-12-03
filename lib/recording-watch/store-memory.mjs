// Recording watch (2026-12-04): the outbox and the marks in memory, for the tests and a site without
// a database. Same rules as store-postgres.mjs, which tests/recording-watch/*.test.mjs hold both to.
// Every method is one synchronous step behind an await, so two watches in one process interleave
// only between steps, as two database sessions would between statements.

const copy = value => (value == null ? value : { ...value });

export function createMemoryStore() {
  const notices = new Map();
  const marks = new Map();
  const tick = () => Promise.resolve();

  return {
    kind: 'memory',
    async existing(keys) {
      await tick();
      return new Set(keys.filter(key => notices.has(key)));
    },
    // One row per key: a notice found again is not queued again.
    async enqueue(list, now) {
      await tick();
      let added = 0;
      for (const notice of list) {
        if (notices.has(notice.key)) continue;
        notices.set(notice.key, {
          key: notice.key, kind: notice.kind, lessonId: notice.lessonId ?? null, subject: notice.subject, body: notice.body,
          status: 'pending', attempts: 0, leaseOwner: null, leaseUntil: null, leaseVersion: 0, availableAt: now,
          messageId: null, error: null, createdAt: now, sentAt: null,
        });
        added += 1;
      }
      return added;
    },
    // The oldest due notice, or one whose sender's lease ran out, for this sender alone.
    async claim({ workerId, now, leaseMs }) {
      await tick();
      const due = [...notices.values()]
        .filter(entry => (entry.status === 'pending' && entry.availableAt <= now) || (entry.status === 'sending' && entry.leaseUntil <= now))
        .sort((a, b) => a.availableAt - b.availableAt || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))[0];
      if (!due) return null;
      Object.assign(due, { status: 'sending', leaseOwner: workerId, leaseUntil: now + leaseMs, leaseVersion: due.leaseVersion + 1, attempts: due.attempts + 1 });
      return { notice: copy(due), leaseVersion: due.leaseVersion };
    },
    // Fenced: only the sender holding this lease can settle the notice.
    async settle({ key, leaseVersion, now, status, availableAt = now, messageId = null, error = null }) {
      await tick();
      const entry = notices.get(key);
      if (!entry || entry.status !== 'sending' || entry.leaseVersion !== leaseVersion) return false;
      Object.assign(entry, {
        status, leaseOwner: null, leaseUntil: null, error,
        ...(status === 'sent' ? { sentAt: now, messageId } : {}),
        ...(status === 'pending' ? { availableAt } : {}),
      });
      return true;
    },
    async notice(key) {
      await tick();
      return copy(notices.get(key) ?? null);
    },
    async counts() {
      await tick();
      const out = { pending: 0, sending: 0, sent: 0, dead: 0 };
      for (const entry of notices.values()) out[entry.status] += 1;
      return out;
    },
    async marks(ids) {
      await tick();
      return new Map(ids.filter(id => marks.has(id)).map(id => [id, copy(marks.get(id))]));
    },
    // The last look at a copy. Since when it has been missing is kept from the first look that missed
    // it, and cleared once it is found as filed.
    async markChecked({ id, state, now }) {
      await tick();
      const mark = marks.get(id) ?? { id, checkedAt: null, copyState: null, missingSince: null, autoRetries: 0, lastAutoRetryAt: null };
      Object.assign(mark, { checkedAt: now, copyState: state, missingSince: state === 'present' ? null : mark.missingSince ?? now });
      marks.set(id, mark);
      return copy(mark);
    },
    // One automatic retry, taken only if the count is still the one the caller read and the last
    // retry is old enough: of two watches at once, one gets it.
    async takeAutoRetry({ id, expected, now, minGapMs }) {
      await tick();
      const mark = marks.get(id);
      const count = mark?.autoRetries ?? 0;
      if (count !== expected) return false;
      if (mark?.lastAutoRetryAt != null && mark.lastAutoRetryAt > now - minGapMs) return false;
      marks.set(id, { ...(mark ?? { id, checkedAt: null, copyState: null, missingSince: null }), autoRetries: count + 1, lastAutoRetryAt: now });
      return true;
    },
  };
}
