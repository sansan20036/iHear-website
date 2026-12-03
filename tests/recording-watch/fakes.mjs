// Stand-ins for the recording watch's tests (watch.test.mjs over the store in memory,
// postgres.test.mjs over PostgreSQL): a classroom store, Google Drive and a mail service that, like
// Resend, sends a key once and answers a repeated key with the first answer. Synthetic only: no
// address, name or link here is real.
import { MINUTE_MS } from '../../lib/recording-watch/plan.mjs';

export const ENV = Object.freeze({
  CLASSROOM_RECORDING_WATCH: 'on',
  CLASSROOM_NOTICE_TO: 'owner@example.test, team@example.test',
  ACADEMY_INQUIRY_FROM: 'iHear Academy <academy@example.test>',
  RESEND_API_KEY: 're_test_not_a_real_key',
});
// 2026-12-04 00:00 in Taipei (before the summary hour).
export const T = Date.UTC(2026, 11, 3, 16, 0, 0);
export const iso = at => new Date(at).toISOString();
// Names people typed: they must never reach an e-mail.
export const STUDENTS = Object.freeze(['Ann Lee', 'Mia Wang']);

export function lessonAt(id, room, start, minutes = 120) {
  return { id, code: `TEST-${id}`, date: iso(start).slice(0, 10), startsAt: iso(start), endsAt: iso(start + minutes * MINUTE_MS), cancelled: false, room, participants: STUDENTS.map((name, index) => ({ code: `S${index}`, role: 'student', englishName: name })) };
}

export function fileRow(id, lessonId, status, { job = null, driveFileId = null, size = 1000, hold = null, retention = [] } = {}) {
  return { record: { providerFileId: id, lessonId, status, hold, size, md5: null, driveFileId, plannedName: `2026-12-03_Room2_${STUDENTS[0].replace(' ', '')}_第1段.mp4` }, job, retention };
}

export const anomaly = (lessonId, code, openedAt, extra = {}) => ({ lessonId, code, severity: 'error', firstSeenAt: openedAt, openedAt, lastSeenAt: openedAt, resolvedAt: null, acknowledgedBy: null, acknowledgedAt: null, note: null, ...extra });

export function classroomOf({ lessons = [], rows = [], anomalies = [] } = {}) {
  const events = [];
  const requeues = [];
  return {
    lessons, rows, anomalies, events, requeues,
    async listLessons({ from, to }) { return lessons.filter(lesson => Date.parse(lesson.endsAt) >= from && Date.parse(lesson.startsAt) <= to).map(lesson => ({ ...lesson })); },
    async filings(ids) { return rows.filter(row => ids.includes(row.record.lessonId)).map(row => ({ ...row, record: { ...row.record }, job: row.job && { ...row.job } })); },
    async listAnomalies(ids) { return anomalies.filter(item => ids.includes(item.lessonId)).map(item => ({ ...item })); },
    // Like the store's: the recording's row is locked, so of two retries at once one requeues.
    async requeueFiling({ providerFileId, now, events: given }) {
      await Promise.resolve();
      const row = rows.find(entry => entry.record.providerFileId === providerFileId);
      if (!row) return { ok: false, reason: 'NOT_FOUND' };
      if (row.record.status !== 'FAILED') return { ok: false, reason: 'NOT_FAILED' };
      row.record.status = 'PENDING';
      row.job = { status: 'pending', attempts: 0, error: null, blockedReason: null };
      events.push(...given);
      requeues.push({ providerFileId, now });
      return { ok: true };
    },
  };
}

// The mail service: one e-mail per key within its memory; the same key and body answer as the first
// time; the same key with another body is refused (409 invalid_idempotent_request). `script` holds
// what the next calls meet: { network }, { status, name, headers }, or { loseAnswer } (the e-mail is
// accepted, then the answer is lost on the way back).
export function mailService() {
  const keys = new Map();
  const deliveries = [];
  const script = [];
  const calls = [];
  const fetchImpl = async (url, init) => {
    const key = init.headers['Idempotency-Key'];
    calls.push({ url, key, body: JSON.parse(init.body) });
    const step = script.shift() ?? {};
    if (step.network) throw Object.assign(new Error('connection reset'), { name: 'TypeError' });
    if (step.status) return new Response(JSON.stringify({ name: step.name ?? 'server_error' }), { status: step.status, headers: step.headers ?? {} });
    const seen = keys.get(key);
    if (seen) {
      if (seen.body !== init.body) return new Response(JSON.stringify({ name: 'invalid_idempotent_request' }), { status: 409 });
      return new Response(JSON.stringify({ id: seen.id }), { status: 200 });
    }
    const id = `msg-${deliveries.length + 1}`;
    keys.set(key, { body: init.body, id });
    deliveries.push({ key, ...JSON.parse(init.body) });
    if (step.loseAnswer) throw Object.assign(new Error('the answer was lost'), { name: 'TypeError' });
    return new Response(JSON.stringify({ id }), { status: 200 });
  };
  return { fetchImpl, deliveries, script, calls };
}

export function driveOf(files = {}, { fail = false } = {}) {
  const asked = [];
  return {
    asked,
    async getFile(id) {
      asked.push(id);
      if (fail) throw Object.assign(new Error('no access'), { code: 'DRIVE_AUTH' });
      return files[id] ?? null;
    },
  };
}
