// The outbox's and the marks' rules, one list for both stores (lib/recording-watch/store-memory.mjs
// and store-postgres.mjs): watch.test.mjs runs it over the first, postgres.test.mjs over the second,
// each case on an empty store. Times are given, never read from a clock.
import assert from 'node:assert/strict';

const T = Date.UTC(2026, 11, 4, 1, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const notice = (key, extra = {}) => ({ key, kind: key.split(':', 1)[0], lessonId: key.startsWith('summary:') ? null : 'L1', subject: `subject ${key}`, body: `body ${key}`, ...extra });

export const STORE_CONTRACT = Object.freeze([
  ['a notice found twice is queued once, as first found', async store => {
    assert.equal(await store.enqueue([notice('anomaly:L1:FILING_FAILED:1')], T), 1);
    assert.equal(await store.enqueue([notice('anomaly:L1:FILING_FAILED:1', { subject: 'found again' }), notice('summary:2026-12-04')], T + MINUTE), 1);
    assert.deepEqual([...await store.existing(['anomaly:L1:FILING_FAILED:1', 'summary:2026-12-04', 'drive:2026-12-04'])].sort(), ['anomaly:L1:FILING_FAILED:1', 'summary:2026-12-04']);
    assert.deepEqual([...await store.existing([])], []);
    const kept = await store.notice('anomaly:L1:FILING_FAILED:1');
    assert.deepEqual(
      [kept.kind, kept.lessonId, kept.subject, kept.body, kept.status, kept.attempts, kept.leaseVersion, kept.leaseOwner, kept.availableAt, kept.createdAt, kept.sentAt, kept.messageId, kept.error],
      ['anomaly', 'L1', 'subject anomaly:L1:FILING_FAILED:1', 'body anomaly:L1:FILING_FAILED:1', 'pending', 0, 0, null, T, T, null, null, null],
    );
    assert.equal((await store.notice('summary:2026-12-04')).lessonId, null);
    assert.equal(await store.notice('drive:2026-12-04'), null);
    assert.deepEqual(await store.counts(), { pending: 2, sending: 0, sent: 0, dead: 0 });
  }],

  ['claimed one at a time, oldest first, under a lease; only the lease holder settles it', async store => {
    await store.enqueue([notice('anomaly:L1:B:1')], T + MINUTE);
    await store.enqueue([notice('anomaly:L1:A:1')], T);
    assert.equal(await store.claim({ workerId: 'w1', now: T - 1, leaseMs: 2 * MINUTE }), null, 'nothing is due yet');
    const first = await store.claim({ workerId: 'w1', now: T + MINUTE, leaseMs: 2 * MINUTE });
    assert.deepEqual([first.notice.key, first.notice.status, first.notice.attempts, first.leaseVersion, first.notice.leaseOwner, first.notice.leaseUntil], ['anomaly:L1:A:1', 'sending', 1, 1, 'w1', T + 3 * MINUTE]);
    const second = await store.claim({ workerId: 'w2', now: T + MINUTE, leaseMs: 2 * MINUTE });
    assert.equal(second.notice.key, 'anomaly:L1:B:1');
    assert.equal(await store.claim({ workerId: 'w3', now: T + 2 * MINUTE, leaseMs: 2 * MINUTE }), null, 'both are being sent');
    // w1 stops without a word; once its lease ran out w3 takes the notice over, and w1 cannot settle it any more.
    const taken = await store.claim({ workerId: 'w3', now: T + 3 * MINUTE, leaseMs: 2 * MINUTE });
    assert.deepEqual([taken.notice.key, taken.leaseVersion, taken.notice.attempts, taken.notice.leaseOwner], ['anomaly:L1:A:1', 2, 2, 'w3']);
    assert.equal(await store.settle({ key: 'anomaly:L1:A:1', leaseVersion: first.leaseVersion, now: T + 3 * MINUTE, status: 'sent', messageId: 'late' }), false);
    assert.equal(await store.settle({ key: 'anomaly:L1:A:1', leaseVersion: taken.leaseVersion, now: T + 4 * MINUTE, status: 'sent', messageId: 'm-1' }), true);
    assert.equal(await store.settle({ key: 'anomaly:L1:A:1', leaseVersion: taken.leaseVersion, now: T + 4 * MINUTE, status: 'dead', error: 'X' }), false, 'settled once');
    const sent = await store.notice('anomaly:L1:A:1');
    assert.deepEqual([sent.status, sent.messageId, sent.sentAt, sent.leaseOwner, sent.leaseUntil, sent.error], ['sent', 'm-1', T + 4 * MINUTE, null, null, null]);
    // A send to retry: pending again from its new time, the error kept as a code.
    assert.equal(await store.settle({ key: 'anomaly:L1:B:1', leaseVersion: second.leaseVersion, now: T + 2 * MINUTE, status: 'pending', availableAt: T + 7 * MINUTE, error: 'HTTP_503' }), true);
    const waiting = await store.notice('anomaly:L1:B:1');
    assert.deepEqual([waiting.status, waiting.availableAt, waiting.error, waiting.sentAt, waiting.messageId, waiting.leaseOwner], ['pending', T + 7 * MINUTE, 'HTTP_503', null, null, null]);
    assert.equal(await store.claim({ workerId: 'w1', now: T + 6 * MINUTE, leaseMs: 2 * MINUTE }), null);
    const again = await store.claim({ workerId: 'w1', now: T + 7 * MINUTE, leaseMs: 2 * MINUTE });
    assert.deepEqual([again.notice.key, again.notice.attempts, again.leaseVersion], ['anomaly:L1:B:1', 2, 2]);
    assert.equal(await store.settle({ key: 'anomaly:L1:B:1', leaseVersion: again.leaseVersion, now: T + 8 * MINUTE, status: 'dead', error: 'HTTP_403_validation_error' }), true);
    assert.equal(await store.claim({ workerId: 'w1', now: T + DAY, leaseMs: 2 * MINUTE }), null, 'sent and dead notices are never claimed again');
    assert.deepEqual(await store.counts(), { pending: 0, sending: 0, sent: 1, dead: 1 });
  }],

  ['notices due at the same moment go in the order of their keys', async store => {
    await store.enqueue([notice('summary:2026-12-04'), notice('anomaly:L1:Z:1'), notice('copy:abc:1'), notice('drive:2026-12-04')], T);
    const order = [];
    for (let claim = await store.claim({ workerId: 'w', now: T, leaseMs: MINUTE }); claim; claim = await store.claim({ workerId: 'w', now: T, leaseMs: MINUTE })) order.push(claim.notice.key);
    assert.deepEqual(order, ['anomaly:L1:Z:1', 'copy:abc:1', 'drive:2026-12-04', 'summary:2026-12-04']);
  }],

  ['a copy is missing since its first miss, until it is found as filed', async store => {
    assert.equal((await store.marks(['F1'])).size, 0);
    assert.equal((await store.marks([])).size, 0);
    const missing = await store.markChecked({ id: 'F1', state: 'missing', now: T });
    assert.deepEqual([missing.id, missing.checkedAt, missing.copyState, missing.missingSince, missing.autoRetries, missing.lastAutoRetryAt], ['F1', T, 'missing', T, 0, null]);
    const still = await store.markChecked({ id: 'F1', state: 'changed', now: T + DAY });
    assert.deepEqual([still.checkedAt, still.copyState, still.missingSince], [T + DAY, 'changed', T]);
    const found = await store.markChecked({ id: 'F1', state: 'present', now: T + 2 * DAY });
    assert.deepEqual([found.checkedAt, found.copyState, found.missingSince], [T + 2 * DAY, 'present', null]);
    const lostAgain = await store.markChecked({ id: 'F1', state: 'missing', now: T + 3 * DAY });
    assert.equal(lostAgain.missingSince, T + 3 * DAY, 'a new occurrence');
    const site = await store.markChecked({ id: 'site:drive', state: 'present', now: T });
    assert.deepEqual([site.id, site.copyState, site.missingSince], ['site:drive', 'present', null]);
  }],

  ['an automatic retry is taken only on the count read, and not twice within the gap', async store => {
    await store.markChecked({ id: 'F1', state: 'present', now: T - DAY });
    for (const id of ['F1', 'F2']) {
      assert.equal(await store.takeAutoRetry({ id, expected: 1, now: T, minGapMs: 6 * HOUR }), false, 'the count read is stale');
      assert.equal(await store.takeAutoRetry({ id, expected: 0, now: T, minGapMs: 6 * HOUR }), true);
      assert.equal(await store.takeAutoRetry({ id, expected: 0, now: T, minGapMs: 6 * HOUR }), false, 'taken already');
      assert.equal(await store.takeAutoRetry({ id, expected: 1, now: T + 5 * HOUR, minGapMs: 6 * HOUR }), false, 'too soon');
      assert.equal(await store.takeAutoRetry({ id, expected: 1, now: T + 6 * HOUR, minGapMs: 6 * HOUR }), true);
    }
    const marks = await store.marks(['F1', 'F2', 'F3']);
    assert.deepEqual([...marks.keys()].sort(), ['F1', 'F2']);
    const [one, two] = [marks.get('F1'), marks.get('F2')];
    assert.deepEqual([one.autoRetries, one.lastAutoRetryAt, one.copyState, one.checkedAt], [2, T + 6 * HOUR, 'present', T - DAY]);
    assert.deepEqual([two.autoRetries, two.lastAutoRetryAt, two.copyState, two.checkedAt, two.missingSince], [2, T + 6 * HOUR, null, null, null]);
    // A look at the copy afterwards keeps the retries.
    await store.markChecked({ id: 'F2', state: 'missing', now: T + 7 * HOUR });
    assert.deepEqual([(await store.marks(['F2'])).get('F2').autoRetries, (await store.marks(['F2'])).get('F2').missingSince], [2, T + 7 * HOUR]);
  }],
]);
