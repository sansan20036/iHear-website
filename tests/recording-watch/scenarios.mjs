// One scenario, two stores: three whole watches at once. postgres.test.mjs runs it on three
// connections to one database (PG-6, CI only: it needs several connections at a time);
// watch.test.mjs runs it on one store in memory (RW-22), so its expectations are checked here too.
import assert from 'node:assert/strict';

import { HOUR_MS, MINUTE_MS } from '../../lib/recording-watch/plan.mjs';
import { idempotencyKeyOf } from '../../lib/recording-watch/send.mjs';
import { runRecordingWatch } from '../../lib/recording-watch/watch.mjs';
import { ENV, anomaly, classroomOf, fileRow, lessonAt, mailService } from './fakes.mjs';

export async function threeWatchesAtOnce({ outboxes, later }) {
  const start = Date.UTC(2026, 11, 3, 14, 0);
  const opened = start + 3 * HOUR_MS;
  const classroom = classroomOf({
    lessons: [lessonAt('L1', 'Room2', start), lessonAt('L2', 'Room3', start)],
    rows: [
      fileRow('F1', 'L1', 'FAILED', { job: { status: 'dead', attempts: 5, error: 'TRANSIENT: busy', blockedReason: null } }),
      fileRow('F2', 'L2', 'PENDING', { job: { status: 'blocked', attempts: 1, error: null, blockedReason: 'DRIVE_QUOTA' } }),
    ],
    anomalies: [anomaly('L1', 'FILING_FAILED', opened), anomaly('L2', 'FILING_BLOCKED', opened)],
  });
  const mail = mailService();
  // 2026-12-04 09:05 in Taipei: the paused filing's notice and the day's summary are both due.
  const now = Date.UTC(2026, 11, 4, 1, 5);
  const results = await Promise.all(outboxes.map((outbox, index) => runRecordingWatch({
    classroom, outbox, roomName: async lesson => lesson.room, now, env: ENV, fetchImpl: mail.fetchImpl, workerId: `w${index}`,
  })));
  const total = name => results.reduce((sum, result) => sum + result[name], 0);
  // The failed filing: retried once, by one watch, and not told while it is being retried.
  assert.equal(total('autoRetried'), 1);
  assert.equal(classroom.requeues.length, 1);
  // The paused filing and the day's summary: queued once and sent once each.
  assert.deepEqual([total('queued'), total('sent')], [2, 2]);
  assert.deepEqual(mail.deliveries.map(email => email.key).sort(), [idempotencyKeyOf(`anomaly:L2:FILING_BLOCKED:${opened}`), idempotencyKeyOf('summary:2026-12-04')].sort());
  // Later the same day, before the next tick closed the retried filing's problem: nothing new.
  const again = await runRecordingWatch({ classroom, outbox: later, roomName: async lesson => lesson.room, now: now + 10 * MINUTE_MS, env: ENV, fetchImpl: mail.fetchImpl, workerId: 'w9' });
  assert.deepEqual([again.queued, again.sent, again.autoRetried], [0, 0, 0]);
  assert.equal(mail.deliveries.length, 2);
  return { counts: await later.counts() };
}
