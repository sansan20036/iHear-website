// Recording watch (2026-12-04): one pass, run by the scheduled tick after its usual work (the user,
// 2026-12-04: 「自動重試＋異常通知＋定期檢查」, so nobody has to check each recording by hand).
//
//   1. Automatic retries: a filing that failed for a passing reason (the network, a busy service, an
//      expired upload session) is filed again, every 6 hours at most, 3 times at most, through the
//      owners' own retry (one recording is requeued by one caller only).
//   2. The daily look at each filed copy in Drive (lessons of the last 7 days): there, the same size.
//      A missing copy is told, never uploaded again by itself (it may have been deleted on purpose).
//   3. E-mails: the problems the overview marks as errors, the copies found missing, what is wrong with
//      the Drive grant, and the day's summary, each under its own key (plan.mjs).
//   4. Sending, a few at a time, each claimed under a lease (store-*.mjs) and sent under its key.
//
// Idempotent end to end: two passes at once, or a pass that stops anywhere, never upload twice or
// send twice. Each step is either a fixed key (a notice, a retry event), a conditional write (an
// automatic retry is taken on the count read), or a claim with a fencing number (sending).
import {
  DAY_MS, HOUR_MS, WATCH, anomalyNotices, blockedWords, copyNotices, driveNotice, driveProblems, driveSummaryLines,
  failureReason, failureWords, isTold, renderAnomaly, renderCopy, renderDrive, renderSummary, summaryWindow, taipeiDate,
} from './plan.mjs';
import { RETRY_AFTER_MS, sendNotice } from './send.mjs';
import { mailSettings, recordingWatchOn } from './switches.mjs';

export const AUTO_RETRY = Object.freeze({ rounds: 3, gapMs: 6 * HOUR_MS, reasons: Object.freeze(['TRANSIENT', 'RATE_LIMITED', 'SESSION_GONE']) });
export const COPY_CHECK = Object.freeze({ everyMs: DAY_MS, perPass: 10 });
export const SEND = Object.freeze({ perPass: 10, leaseMs: 2 * 60_000, reserveMs: 9_000, expireMs: 2 * DAY_MS });
// The watch's own mark for its look at the Drive grant (at most once an hour, and for the summary).
export const DRIVE_MARK = 'site:drive';
export const DRIVE_EVERY_MS = HOUR_MS;

// What Drive holds for a filed recording: present, missing, changed, or null when Drive cannot be
// asked now (no access): then nothing is concluded.
export async function copyState(drive, record) {
  let file;
  try {
    file = await drive.getFile(record.driveFileId);
  } catch {
    return null;
  }
  if (!file || file.trashed) return 'missing';
  if (Number(record.size) > 0 && file.size != null && Number(file.size) !== Number(record.size)) return 'changed';
  if (record.md5 && file.md5 && file.md5 !== record.md5) return 'changed';
  return 'present';
}

const retryEvent = (record, round, reason, now) => ({
  source: 'server', type: 'p1.filing_retry', lessonId: record.lessonId, providerFileId: record.providerFileId,
  actor: 'automatic-retry', reason: `automatic retry ${round} of ${AUTO_RETRY.rounds} (${reason})`, occurredAt: now, receivedAt: now,
  key: `p1.filing_retry:${record.providerFileId}:auto:${round}`,
});

/**
 * @param {{
 *   classroom: any, outbox: any, drive?: any, driveView?: (() => Promise<any>) | null,
 *   roomName?: (lesson: any) => Promise<string | null> | string | null, isDeleted?: (row: any) => boolean,
 *   now: number, clock?: () => number, deadline?: number, env?: Record<string, string | undefined>,
 *   fetchImpl?: typeof fetch, workerId?: string,
 * }} input
 */
export async function runRecordingWatch({
  classroom, outbox, drive = null, driveView = null, roomName = async lesson => lesson?.roomLabel ?? lesson?.code ?? null,
  isDeleted = () => false, now, clock = () => now, deadline = Infinity, env = process.env, fetchImpl = globalThis.fetch, workerId = 'watch',
}) {
  if (!recordingWatchOn(env)) return { on: false };
  const result = { on: true, lessons: 0, autoRetried: 0, copiesChecked: 0, copyProblems: 0, queued: 0, sent: 0, retrying: 0, dead: 0, mail: 'ok' };
  const lessons = await classroom.listLessons({ from: now - WATCH.lookBackMs, to: now + HOUR_MS });
  result.lessons = lessons.length;
  const byId = new Map(lessons.map(lesson => [lesson.id, lesson]));
  const ids = lessons.map(lesson => lesson.id);
  const rows = ids.length ? await classroom.filings(ids) : [];
  const marks = await outbox.marks([...rows.map(row => row.record.providerFileId), DRIVE_MARK]);
  const time = () => clock();

  // 1. Automatic retries.
  const taken = new Set();
  for (const row of rows) {
    if (time() >= deadline) break;
    const { record } = row;
    const reason = failureReason(row);
    if (record.status !== 'FAILED' || record.hold || !AUTO_RETRY.reasons.includes(reason) || isDeleted(row)) continue;
    const done = marks.get(record.providerFileId)?.autoRetries ?? 0;
    if (done >= AUTO_RETRY.rounds) continue;
    if (!(await outbox.takeAutoRetry({ id: record.providerFileId, expected: done, now, minGapMs: AUTO_RETRY.gapMs }))) continue;
    taken.add(record.providerFileId);
    const answer = await classroom.requeueFiling({ providerFileId: record.providerFileId, now, events: [retryEvent(record, done + 1, reason, now)] });
    marks.set(record.providerFileId, { ...(marks.get(record.providerFileId) ?? {}), autoRetries: done + 1, lastAutoRetryAt: now });
    if (answer?.ok) result.autoRetried += 1;
  }

  // 2. The daily look at the filed copies.
  if (drive) {
    // A copy deleted under the retention period is gone on purpose: never looked for.
    const due = rows
      .filter(row => (row.record.status === 'STORED' || row.record.status === 'QUARANTINED') && row.record.driveFileId && !isDeleted(row))
      .filter(({ record }) => { const checked = marks.get(record.providerFileId)?.checkedAt; return checked == null || now - checked >= COPY_CHECK.everyMs; })
      .slice(0, COPY_CHECK.perPass);
    for (const row of due) {
      if (time() >= deadline) break;
      const state = await copyState(drive, row.record);
      if (!state) continue;
      const mark = await outbox.markChecked({ id: row.record.providerFileId, state, now });
      marks.set(row.record.providerFileId, { ...(marks.get(row.record.providerFileId) ?? {}), ...mark });
      result.copiesChecked += 1;
      if (state !== 'present') result.copyProblems += 1;
    }
  }

  // Lessons with a failed filing the automatic retries are still on (rounds left, or one taken just
  // now): their 「歸檔失敗」 is told once the retries are used up; a failure retrying cannot help is
  // told at once. Meanwhile the day's summary shows it.
  const retrying = new Set();
  for (const row of rows) {
    const { record } = row;
    if (record.status !== 'FAILED' || record.hold || !AUTO_RETRY.reasons.includes(failureReason(row)) || isDeleted(row)) continue;
    if ((marks.get(record.providerFileId)?.autoRetries ?? 0) < AUTO_RETRY.rounds || taken.has(record.providerFileId)) retrying.add(record.lessonId);
  }
  // The overview's filing problems are brought up to date by the tick, so one can lag a tick behind
  // the recordings (a retry taken just now, by this watch or one beside it; a tick that did not
  // finish). They are told only while a recording of the lesson is failed or paused as read now.
  const failedNow = new Set(rows.filter(row => row.record.status === 'FAILED' && !isDeleted(row)).map(row => row.record.lessonId));
  const pausedNow = new Set(rows.filter(row => row.job?.blockedReason && !isDeleted(row)).map(row => row.record.lessonId));
  const current = item => (item.code === 'FILING_FAILED' ? failedNow.has(item.lessonId) : item.code === 'FILING_BLOCKED' ? pausedNow.has(item.lessonId) : true);

  // 3. The notices due now: their keys first, words only for the ones not queued yet.
  const anomalies = ids.length ? await classroom.listAnomalies(ids) : [];
  const dueAnomalies = anomalyNotices({ anomalies: anomalies.filter(item => current(item) && !(item.code === 'FILING_FAILED' && retrying.has(item.lessonId))), now });
  const copies = rows.map(({ record }) => ({ providerFileId: record.providerFileId, lessonId: record.lessonId, state: marks.get(record.providerFileId)?.copyState ?? null, missingSince: marks.get(record.providerFileId)?.missingSince ?? null }));
  const dueCopies = copyNotices({ copies, now });
  const window = summaryWindow(now);
  const driveKey = `drive:${taipeiDate(now)}`;
  const known = await outbox.existing([...dueAnomalies.map(notice => notice.key), ...dueCopies.map(notice => notice.key), driveKey, ...(window.due ? [window.key] : [])]);
  const summaryDue = window.due && !known.has(window.key);

  // The Drive grant, looked at once an hour (and when the summary needs it); site grant only.
  let view = null;
  let problems = [];
  const lastDriveLook = marks.get(DRIVE_MARK)?.checkedAt ?? null;
  if (driveView && time() < deadline && (summaryDue || (!known.has(driveKey) && (lastDriveLook == null || now - lastDriveLook >= DRIVE_EVERY_MS)))) {
    view = await Promise.resolve().then(driveView).catch(() => null);
    await outbox.markChecked({ id: DRIVE_MARK, state: 'present', now });
    problems = driveProblems({ view, now });
  }

  const names = new Map();
  const lessonView = async lessonId => {
    const lesson = byId.get(lessonId);
    if (!lesson) return null;
    if (!names.has(lessonId)) names.set(lessonId, await Promise.resolve(roomName(lesson)).catch(() => null));
    return { ...lesson, roomName: names.get(lessonId) };
  };
  const partOf = providerFileId => {
    const record = rows.find(row => row.record.providerFileId === providerFileId)?.record;
    if (!record) return null;
    const siblings = rows.filter(row => row.record.lessonId === record.lessonId).map(row => row.record);
    return siblings.indexOf(record) + 1 || null;
  };

  // Why a lesson's filing paused or failed, in words (never a file's name).
  const reasonsOf = (lessonId, code) => {
    const own = rows.filter(row => row.record.lessonId === lessonId && !isDeleted(row));
    if (code === 'FILING_BLOCKED') return [...new Set(own.filter(row => row.job?.blockedReason).map(row => blockedWords(row.job.blockedReason)))];
    if (code === 'FILING_FAILED') return [...new Set(own.filter(row => row.record.status === 'FAILED').map(row => failureWords(failureReason(row))))];
    return [];
  };

  const fresh = [];
  for (const notice of dueAnomalies) if (!known.has(notice.key)) fresh.push({ ...notice, ...renderAnomaly({ notice, lesson: await lessonView(notice.lessonId), now, reasons: reasonsOf(notice.lessonId, notice.code) }) });
  for (const notice of dueCopies) if (!known.has(notice.key)) fresh.push({ ...notice, ...renderCopy({ notice, lesson: await lessonView(notice.lessonId), part: partOf(notice.providerFileId) }) });
  const drivePlan = driveNotice({ problems, now });
  if (drivePlan && !known.has(drivePlan.key)) fresh.push({ ...drivePlan, ...renderDrive({ problems, now }) });
  if (summaryDue) {
    const inWindow = lessons
      .filter(lesson => { const start = Date.parse(lesson.startsAt); return start >= window.start && start < window.end; })
      .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt) || a.id.localeCompare(b.id));
    const summaryLessons = [];
    for (const lesson of inWindow) {
      const own = rows.filter(row => row.record.lessonId === lesson.id && !isDeleted(row));
      summaryLessons.push({
        ...(await lessonView(lesson.id)),
        recordings: own.map(row => {
          const id = row.record.providerFileId;
          const left = AUTO_RETRY.rounds - (marks.get(id)?.autoRetries ?? 0);
          // A retry taken just now is still under way.
          return { ...row, mark: marks.get(id) ?? null, autoRetriesLeft: AUTO_RETRY.reasons.includes(failureReason(row)) && !row.record.hold ? Math.max(left, taken.has(id) ? 1 : 0) : 0 };
        }),
      });
    }
    const open = [];
    for (const anomaly of anomalies) {
      if (!isTold(anomaly) || !current(anomaly) || anomaly.resolvedAt != null || (anomaly.acknowledgedAt != null && anomaly.acknowledgedAt >= anomaly.openedAt) || now - anomaly.openedAt > WATCH.lookBackMs) continue;
      const lesson = await lessonView(anomaly.lessonId);
      open.push({ lessonId: anomaly.lessonId, roomName: lesson?.roomName, startsAt: lesson?.startsAt ?? new Date(anomaly.openedAt).toISOString(), code: anomaly.code, openedAt: anomaly.openedAt });
    }
    for (const copy of copies) {
      if ((copy.state !== 'missing' && copy.state !== 'changed') || copy.missingSince == null) continue;
      const lesson = await lessonView(copy.lessonId);
      open.push({ lessonId: copy.lessonId, roomName: lesson?.roomName, startsAt: lesson?.startsAt ?? new Date(copy.missingSince).toISOString(), label: copy.state === 'missing' ? 'Drive 裡找不到一段錄影' : 'Drive 裡的一段錄影和存進去時不一樣', openedAt: copy.missingSince });
    }
    fresh.push({
      key: window.key, kind: 'summary', lessonId: null,
      ...renderSummary({ window, lessons: summaryLessons, open, drive: driveSummaryLines({ grant: Boolean(driveView), view, problems, now }), driveTrouble: problems.length > 0, now }),
    });
  }
  result.queued = fresh.length ? await outbox.enqueue(fresh, now) : 0;

  // 4. Sending.
  const mail = mailSettings(env);
  if (!mail.ok) {
    result.mail = `waiting for ${mail.missing.join(', ')}`;
    return result;
  }
  for (let sent = 0; sent < SEND.perPass && time() < deadline - SEND.reserveMs; sent += 1) {
    const claim = await outbox.claim({ workerId, now: time(), leaseMs: SEND.leaseMs });
    if (!claim) break;
    const { notice, leaseVersion } = claim;
    // Not sent for two days (the mail settings were missing): too late to be of use.
    if (time() - notice.createdAt > SEND.expireMs) {
      await outbox.settle({ key: notice.key, leaseVersion, now: time(), status: 'dead', error: 'EXPIRED' });
      result.dead += 1;
      continue;
    }
    const answer = await sendNotice({ notice, mail, fetchImpl });
    const at = time();
    if (answer.outcome === 'sent') {
      if (await outbox.settle({ key: notice.key, leaseVersion, now: at, status: 'sent', messageId: answer.messageId ?? null, error: answer.error ?? null })) result.sent += 1;
    } else if (answer.outcome === 'retry' && notice.attempts <= RETRY_AFTER_MS.length) {
      const wait = Math.max(RETRY_AFTER_MS[notice.attempts - 1], answer.retryAfterMs ?? 0);
      await outbox.settle({ key: notice.key, leaseVersion, now: at, status: 'pending', availableAt: at + wait, error: answer.error ?? null });
      result.retrying += 1;
    } else {
      await outbox.settle({ key: notice.key, leaseVersion, now: at, status: 'dead', error: answer.error ?? 'GAVE_UP' });
      result.dead += 1;
    }
  }
  return result;
}
