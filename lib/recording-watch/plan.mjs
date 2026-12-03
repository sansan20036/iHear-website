// Recording watch (2026-12-04): which e-mails are due, under which keys, and their words. Pure: no
// store, no network, no clock of its own (every time comes in), so the same facts always give the
// same keys. A key names one occurrence of one thing (a problem as it opened, a day's summary), which
// is what makes finding it again, by another watch at the same moment or by the next one, harmless:
// the outbox keeps one row per key and the mail service sends a key once.
//
// The e-mails say which room, when, what is wrong and what to do. They never carry a person's name
// (students' English names are in some recordings' file names, so those are never quoted), an e-mail
// address or a link: the details are on the owners' page 「線上教室」.
import { createHash } from 'node:crypto';

import { LABELS } from '../../tools/recording-pathway/classroom/live-dashboard.mjs';

export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;
export const WATCH = Object.freeze({
  // Lessons, problems and copies older than this are left alone (and nothing old is sent when the
  // watch is first switched on).
  lookBackMs: 7 * DAY_MS,
  // A problem must last this long before its first e-mail: some clear by themselves within minutes
  // (a stop Zoom confirms a little late).
  settleMs: 15 * MINUTE_MS,
  // Then at most one reminder a day, at most this many, while nobody marked it handled.
  reminders: 3,
  // The daily summary goes with the first watch after this hour, Taiwan time.
  summaryHour: 9,
  // The Drive card's warnings (drive-words.ts): the grant's end within 48 hours; under 1 GiB free.
  driveExpiryWarnMs: 48 * HOUR_MS,
  driveSpaceLowBytes: 1024 ** 3,
  // One 2-hour lesson is about 200 MB (Room2's 180 MB on 12/03), as on the Drive card.
  lessonBytes: 200 * 1024 ** 2,
});
// Taiwan keeps one offset all year.
const TAIPEI_OFFSET_MS = 8 * HOUR_MS;

// --- Times -----------------------------------------------------------------------------------
const formatters = new Map();
function fields(at, timeZone) {
  if (!formatters.has(timeZone)) {
    formatters.set(timeZone, new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }));
  }
  const out = {};
  for (const part of formatters.get(timeZone).formatToParts(new Date(at))) out[part.type] = part.value;
  return out;
}
const monthDay = (at, zone) => { const f = fields(at, zone); return `${f.month}/${f.day} ${f.hour}:${f.minute}`; };
const clock = (at, zone) => { const f = fields(at, zone); return `${f.hour}:${f.minute}`; };
const dayOf = (at, zone) => { const f = fields(at, zone); return `${f.year}-${f.month}-${f.day}`; };
export const taipeiDate = at => dayOf(at, 'Asia/Taipei');
export const taipeiHour = at => Number(fields(at, 'Asia/Taipei').hour);

// "12/03 00:00–02:00（台北）／12/02 11:00–13:00（美東）"
export function lessonTimes(startsAt, endsAt) {
  const one = (zone, name) => {
    const end = endsAt == null ? '' : dayOf(startsAt, zone) === dayOf(endsAt, zone) ? `–${clock(endsAt, zone)}` : `–${monthDay(endsAt, zone)}`;
    return `${monthDay(startsAt, zone)}${end}（${name}）`;
  };
  return `${one('Asia/Taipei', '台北')}／${one('America/New_York', '美東')}`;
}
export const taipeiTime = at => `${monthDay(at, 'Asia/Taipei')}（台北時間）`;

const span = ms => (ms >= DAY_MS ? `${Math.floor(ms / DAY_MS)} 天` : ms >= HOUR_MS ? `${Math.floor(ms / HOUR_MS)} 小時` : `${Math.max(1, Math.floor(ms / MINUTE_MS))} 分鐘`);
const gigabytes = bytes => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

// --- What is told --------------------------------------------------------------------------------
// The problems the e-mails are about (the user, 2026-12-04: tell when a recording or its filing
// fails): a recording that did not start or stopped by itself, one that may still be running when it
// should not, and a file that did not arrive or was not filed. Only while the overview marks them as
// errors. Attendance, connection quality and who is in the room stay on the owners' page.
export const NOTICE_CODES = Object.freeze([
  'RECORDING_FAILED', 'START_UNCONFIRMED', 'RECORDING_STOPPED_UNEXPECTEDLY', 'RECORDING_ACTION_UNKNOWN', 'UNAPPROVED_RECORDING_START',
  'WITHDRAWAL_STOP_UNCONFIRMED', 'EMERGENCY_STOP_UNCONFIRMED', 'LESSON_CANCELLED_STOP_UNCONFIRMED', 'LESSON_END_STOP_UNCONFIRMED', 'OLD_ROOM_STOP_UNCONFIRMED',
  'FILE_OVERDUE', 'FILING_FAILED', 'FILING_BLOCKED', 'FILING_DELAYED', 'RECORDING_REFUSED',
]);
export const isTold = anomaly => anomaly.severity === 'error' && NOTICE_CODES.includes(anomaly.code);

// Why a filing failed, from its job's error ("CODE: what happened"), and in words.
export const failureReason = row => /^([A-Z_]{3,40}):/.exec(String(row?.job?.error ?? ''))?.[1] ?? null;
const FAILURE_WORDS = Object.freeze({ TRANSIENT: '網路或服務暫時出錯', RATE_LIMITED: '服務暫時限制了次數', SESSION_GONE: '上傳連線過期' });
export const failureWords = code => (!code ? '原因不明' : FAILURE_WORDS[code] ?? LABELS.filingBlocked[code] ?? `其他原因（${code}）`);
export const blockedWords = code => LABELS.filingBlocked[code] ?? `其他原因（${code}）`;

// --- Keys --------------------------------------------------------------------------------------
// A recording's id may hold characters a key does not take: it is named by a short digest instead.
export const fileTag = providerFileId => createHash('sha256').update(String(providerFileId)).digest('hex').slice(0, 20);

// The problems told (isTold), each occurrence once, then a reminder a day.
export function anomalyNotices({ anomalies, now }) {
  const due = [];
  for (const anomaly of anomalies) {
    if (!isTold(anomaly) || anomaly.resolvedAt != null) continue;
    // Marked handled (acknowledged) since this occurrence opened: no more e-mails about it.
    if (anomaly.acknowledgedAt != null && anomaly.acknowledgedAt >= anomaly.openedAt) continue;
    const age = now - anomaly.openedAt;
    if (age < WATCH.settleMs || age > WATCH.lookBackMs) continue;
    const day = Math.min(Math.floor(age / DAY_MS), WATCH.reminders);
    const base = `${anomaly.lessonId}:${anomaly.code}:${anomaly.openedAt}`;
    // One key per day of the occurrence: day 0 the notice, days 1 to 3 a reminder each. A watch
    // switched on late sends only the current day's, never a backlog.
    due.push(day === 0
      ? { key: `anomaly:${base}`, kind: 'anomaly', lessonId: anomaly.lessonId, code: anomaly.code, openedAt: anomaly.openedAt, day }
      : { key: `reminder:${base}:${day}`, kind: 'reminder', lessonId: anomaly.lessonId, code: anomaly.code, openedAt: anomaly.openedAt, day });
  }
  return due;
}

// A copy in Drive that is gone or not as filed: one e-mail per occurrence.
export function copyNotices({ copies, now }) {
  return copies
    .filter(copy => (copy.state === 'missing' || copy.state === 'changed') && copy.missingSince != null && now - copy.missingSince <= WATCH.lookBackMs)
    .map(copy => ({ key: `copy:${fileTag(copy.providerFileId)}:${copy.missingSince}`, kind: 'copy', lessonId: copy.lessonId ?? null, providerFileId: copy.providerFileId, state: copy.state, missingSince: copy.missingSince }));
}

// What is wrong with the site's Drive grant, as the Drive card would say it, worst first.
export function driveProblems({ view, now }) {
  if (!view) return [];
  const problems = [];
  const reconnect = '請老師用「同一個」Google 帳號到網站後台「線上教室」的 Google 雲端硬碟卡片按「重新連接」。';
  if (view.state !== 'connected') {
    problems.push({ code: 'NOT_CONNECTED', text: '網站目前沒有連接 Google 雲端硬碟，錄影存不進 Drive。', action: '請老師用同一個 Google 帳號到網站後台「線上教室」的 Google 雲端硬碟卡片按「連接」。' });
    return problems;
  }
  const expiresAt = view.refreshExpiresAt == null ? null : Date.parse(view.refreshExpiresAt);
  if (expiresAt != null && Number.isFinite(expiresAt)) {
    if (expiresAt <= now) problems.push({ code: 'EXPIRED', text: `Google 雲端硬碟的授權已在 ${taipeiTime(expiresAt)} 到期，錄影存不進 Drive。`, action: reconnect });
    else if (expiresAt - now <= WATCH.driveExpiryWarnMs) problems.push({ code: 'EXPIRING', text: `Google 雲端硬碟的授權將在 ${taipeiTime(expiresAt)} 到期（還有 ${span(expiresAt - now)}）。`, action: reconnect });
  }
  const check = view.check;
  if (check?.token === 'refused' && !problems.some(problem => problem.code === 'EXPIRED')) {
    problems.push({ code: 'REFUSED', text: 'Google 不接受網站的授權（可能已被取消或過期），錄影存不進 Drive。', action: reconnect });
  }
  if (check?.folder === 'missing') problems.push({ code: 'FOLDER_MISSING', text: '錄影資料夾在 Google 雲端硬碟裡找不到（可能被刪除或移到垃圾桶）。', action: '請把資料夾從垃圾桶還原；如果已經永久刪除，請在後台按「重新連接」讓網站建立新的資料夾。' });
  if (check?.sharing === 'blocked') problems.push({ code: 'SHARED', text: '錄影資料夾的分享範圍超出錄影政策（例如「知道連結的任何人」），網站暫停存檔。', action: '請把資料夾的「一般存取權」改回「限制」，網站會自動接著存。' });
  const space = check?.space;
  if (space && space.limit != null && space.limit - space.usage < WATCH.driveSpaceLowBytes) {
    const free = Math.max(0, space.limit - space.usage);
    problems.push({ code: 'SPACE_LOW', text: `Google 帳號的空間只剩 ${gigabytes(free)}，大約只夠再存 ${Math.floor(free / WATCH.lessonBytes)} 堂 2 小時的課（Gmail 和相簿也算在內）。`, action: '請清出空間或升級 Google 帳號的容量，錄影才存得進去。' });
  }
  return problems;
}

// One Drive e-mail a day at most, while anything is wrong.
export function driveNotice({ problems, now }) {
  return problems.length ? { key: `drive:${taipeiDate(now)}`, kind: 'drive', lessonId: null } : null;
}

// The day's summary: due after 09:00 Taiwan time, once per date; it covers the 24 hours before 09:00.
export function summaryWindow(now) {
  const date = taipeiDate(now);
  const [year, month, day] = date.split('-').map(Number);
  const end = Date.UTC(year, month - 1, day, WATCH.summaryHour) - TAIPEI_OFFSET_MS;
  return { key: `summary:${date}`, date, due: now >= end, start: end - DAY_MS, end };
}

// --- Words -------------------------------------------------------------------------------------
const SIGNATURE = [
  '',
  '——',
  '這封信由 iHear 網站的自動檢查寄出（每 5 分鐘檢查一次）。信裡不放學生的名字或連結，詳細情形請到網站後台「線上教室」查看。',
];
const EXTRA_LABELS = Object.freeze({ RECORDING_ACTION_UNKNOWN: '錄影開始或停止的結果不明' });
const anomalyLabel = code => LABELS.anomaly[code] ?? EXTRA_LABELS[code] ?? code;

// What happens next and what a person can do. Only what the site really does: the owners' own
// 「重新歸檔」 is on the block rooms' page alone, so it is not offered here.
const LOOK = '請負責網站的人到網站後台「線上教室」查看這堂課。';
const STILL_RUNNING = '網站要求停止錄影，但 Zoom 還沒有確認已經停止，錄影可能還在進行。網站會繼續要求停止；請負責網站的人盡快到網站後台「線上教室」查看這堂課。';
const ADVICE = Object.freeze({
  FILING_BLOCKED: '錄影暫時存不進 Google 雲端硬碟，網站每 30 分鐘會再試一次，問題排除後會自動接著存。原因是雲端硬碟的空間、授權、資料夾或分享範圍時，請看網站後台「線上教室」的 Google 雲端硬碟卡片；其他原因請負責網站的人到網站後台「線上教室」查看這堂課。',
  FILING_FAILED: `錄影沒有存進 Google 雲端硬碟，網站的自動再試已經用完或幫不上忙。${LOOK}錄影存進 Drive 之前，網站不會刪除 Zoom 上的原檔。`,
  FILING_DELAYED: `Zoom 已經處理好錄影，但很久還沒存進 Google 雲端硬碟。網站會繼續自動搬；如果一直沒有進展，${LOOK}`,
  FILE_OVERDUE: '上課結束一段時間了，Zoom 的錄影檔還沒送到網站。網站會再向 Zoom 確認；如果一直沒有，請 Zoom 帳號負責人到 Zoom 後台查看這堂課有沒有雲端錄影。',
  RECORDING_FAILED: `Zoom 確認這堂課的錄影沒有啟動成功，這堂課可能沒有錄到。${LOOK}`,
  START_UNCONFIRMED: `網站已要求開始錄影，但 Zoom 一直沒有確認，這堂課可能沒有錄到。${LOOK}`,
  RECORDING_STOPPED_UNEXPECTEDLY: `錄影在上課中意外停止，之後的部分可能沒有錄到。${LOOK}`,
  RECORDING_ACTION_UNKNOWN: `網站要求開始或停止錄影，但不知道 Zoom 有沒有照做；網站會先向 Zoom 確認再處理。如果一直沒有解決，${LOOK}`,
  UNAPPROVED_RECORDING_START: '出現沒有經過網站核准的錄影（例如有人直接在 Zoom 開始錄影）。請負責網站的人盡快到網站後台「線上教室」查看這堂課。',
  WITHDRAWAL_STOP_UNCONFIRMED: STILL_RUNNING,
  EMERGENCY_STOP_UNCONFIRMED: STILL_RUNNING,
  LESSON_CANCELLED_STOP_UNCONFIRMED: STILL_RUNNING,
  LESSON_END_STOP_UNCONFIRMED: STILL_RUNNING,
  OLD_ROOM_STOP_UNCONFIRMED: STILL_RUNNING,
  RECORDING_REFUSED: `Zoom 送來的錄影通知格式不符，網站沒有把它交給存檔。${LOOK}`,
});
const DEFAULT_ADVICE = LOOK;

// `reasons`: why, in words, when the site knows (a filing paused or failed).
export function renderAnomaly({ notice, lesson, now, reasons = [] }) {
  const room = lesson?.roomName || '（教室）';
  const label = anomalyLabel(notice.code);
  const reminder = notice.kind === 'reminder';
  const subject = reminder ? `[iHear 線上教室] 提醒：${room}「${label}」還沒解決（已 ${span(now - notice.openedAt)}）` : `[iHear 線上教室] ${room}：${label}`;
  const lines = [
    `教室：${room}`,
    `上課時間：${lesson ? lessonTimes(Date.parse(lesson.startsAt), Date.parse(lesson.endsAt)) : '（不明）'}`,
    `狀況：${label}（${taipeiTime(notice.openedAt)}起）`,
    ...(reasons.length ? [`原因：${reasons.join('；')}`] : []),
    `怎麼處理：${ADVICE[notice.code] ?? DEFAULT_ADVICE}`,
    '',
    reminder
      ? `這件事從 ${taipeiTime(notice.openedAt)} 到現在還沒解決。還沒解決時每天最多提醒一次、最多 ${WATCH.reminders} 次；在網站後台把這件事標記為「已處理」，就不會再提醒。`
      : `還沒解決時，每天最多再提醒一次、最多 ${WATCH.reminders} 次；在網站後台把這件事標記為「已處理」，就不會再提醒。`,
    ...SIGNATURE,
  ];
  return { subject: subject.slice(0, 200), body: lines.join('\n') };
}

export function renderCopy({ notice, lesson, part }) {
  const room = lesson?.roomName || '（教室）';
  const what = notice.state === 'missing' ? 'Google 雲端硬碟裡找不到' : 'Google 雲端硬碟裡的檔案和存進去時不一樣（大小或內容不符）';
  const lines = [
    `教室：${room}`,
    `上課時間：${lesson ? lessonTimes(Date.parse(lesson.startsAt), Date.parse(lesson.endsAt)) : '（不明）'}`,
    `錄影：${part ? `第 ${part} 段` : '一段錄影'}`,
    `狀況：${what}（${taipeiTime(notice.missingSince)}發現）。`,
    '怎麼處理：請到 Google 雲端硬碟的垃圾桶找找看，還原後網站下次檢查就會確認。網站不會自動重新上傳，以免把刻意刪除的錄影又放回去；如果垃圾桶裡也沒有，請負責網站的人處理（Zoom 雲端可能還留著原檔）。',
    ...SIGNATURE,
  ];
  return { subject: `[iHear 線上教室] Drive 裡的錄影有問題：${room} ${lesson ? monthDay(Date.parse(lesson.startsAt), 'Asia/Taipei') : ''}`.trim().slice(0, 200), body: lines.join('\n') };
}

export function renderDrive({ problems, now }) {
  const lines = [
    `網站在 ${taipeiTime(now)} 檢查 Google 雲端硬碟時發現：`,
    '',
    ...problems.flatMap((problem, index) => [`${index + 1}. ${problem.text}`, `   怎麼處理：${problem.action}`]),
    '',
    '同樣的情形每天最多通知一次，直到排除為止。',
    ...SIGNATURE,
  ];
  return { subject: `[iHear 線上教室] Google 雲端硬碟需要處理：${problems.map(problem => DRIVE_TITLES[problem.code]).join('、')}`.slice(0, 200), body: lines.join('\n') };
}
const DRIVE_TITLES = Object.freeze({ NOT_CONNECTED: '沒有連接', EXPIRED: '授權已到期', EXPIRING: '授權快到期', REFUSED: '授權失效', FOLDER_MISSING: '資料夾不見了', SHARED: '資料夾分享範圍太大', SPACE_LOW: '空間不足' });

// One recording's state in words, for the summary.
export function recordingWords(row) {
  const { record, job, mark, autoRetriesLeft } = row;
  if (record.status === 'STORED') {
    if (mark?.copyState === 'missing') return { ok: false, text: 'Drive 裡找不到' };
    if (mark?.copyState === 'changed') return { ok: false, text: 'Drive 裡的檔案和存進去時不一樣' };
    return { ok: true, text: mark?.copyState === 'present' ? '已存進 Drive（已確認還在）' : '已存進 Drive' };
  }
  if (record.status === 'QUARANTINED') return { ok: false, text: '已存到 Drive 的「_待確認」資料夾，需要確認' };
  if (record.status === 'HOLD') return { ok: true, text: '依規則保留在 Zoom，不存進 Drive' };
  if (record.status === 'SKIPPED') return { ok: true, text: '不需要存檔' };
  if (record.status === 'FAILED') {
    const why = failureWords(failureReason(row));
    return { ok: false, text: autoRetriesLeft > 0 ? `存檔失敗（${why}；網站會自動再試）` : `存檔失敗，需要處理（${why}）` };
  }
  if (job?.blockedReason) return { ok: false, text: `存檔暫停：${blockedWords(job.blockedReason)}` };
  return { ok: null, text: '存檔中（正在搬到 Drive）' };
}

// The subject counts lessons, not lines: one failed recording shows both as its own line and as the
// overview's problem for its lesson, and is still one thing to handle.
export function renderSummary({ window, lessons, open, drive, driveTrouble = false, now }) {
  let waiting = 0;
  const troubled = new Set(open.map((item, index) => item.lessonId ?? `open:${index}`));
  const lessonLines = [];
  lessons.forEach((lesson, index) => {
    lessonLines.push(`${index + 1}. ${lesson.roomName || '（教室）'}｜${lessonTimes(Date.parse(lesson.startsAt), Date.parse(lesson.endsAt))}`);
    if (!lesson.recordings.length) { lessonLines.push('   沒有錄影'); return; }
    lesson.recordings.forEach((row, part) => {
      const words = recordingWords(row);
      if (words.ok === null) waiting += 1;
      else if (words.ok === false) troubled.add(lesson.id ?? `lesson:${index}`);
      lessonLines.push(`   第 ${part + 1} 段：${words.text}`);
    });
  });
  const date = window.date.slice(5).replace('-', '/');
  const needs = [troubled.size ? `有 ${troubled.size} 堂課的錄影要處理` : '', driveTrouble ? 'Google 雲端硬碟要處理' : ''].filter(Boolean);
  const subject = needs.length
    ? `iHear 線上教室每日摘要 ${date}：${needs.join('、')}`
    : !lessons.length ? `iHear 線上教室每日摘要 ${date}：過去 24 小時沒有上課`
      : waiting ? `iHear 線上教室每日摘要 ${date}：${lessons.length} 堂課，${waiting} 段錄影還在存檔中`
        : `iHear 線上教室每日摘要 ${date}：${lessons.length} 堂課，錄影都已處理好`;
  const lines = [
    `期間：${taipeiTime(window.start)} 到 ${taipeiTime(window.end)}`,
    '',
    '一、上課與錄影',
    ...(lessonLines.length ? lessonLines : ['   過去 24 小時沒有上課。']),
    '',
    '二、還沒解決的問題',
    ...(open.length ? open.map((item, index) => `${index + 1}. ${item.roomName || '（教室）'}｜${monthDay(Date.parse(item.startsAt), 'Asia/Taipei')}（台北）：${item.label ?? anomalyLabel(item.code)}（已 ${span(now - item.openedAt)}）`) : ['   沒有。']),
    '',
    '三、Google 雲端硬碟',
    ...drive,
    '',
    '如果哪天沒有收到這封摘要，代表網站的自動檢查可能停了，請告訴負責網站的人。',
    ...SIGNATURE,
  ];
  return { subject: subject.slice(0, 200), body: lines.join('\n') };
}

// The Drive lines of the summary: the grant's end and the space left, or what is wrong. `grant`: the
// site files into a teacher's Drive (only then is there a grant to look at); `view` is null when the
// look did not come back this time.
export function driveSummaryLines({ grant, view, problems, now }) {
  if (!grant) return ['   這個網站不是用老師授權的 Google 雲端硬碟存檔，沒有檢查。'];
  if (!view) return ['   這次沒有取得 Google 雲端硬碟的狀態（網站下次檢查會再試）；如果明天的摘要也一樣，請到網站後台「線上教室」的 Google 雲端硬碟卡片看看。'];
  const lines = [];
  if (view.state === 'connected') {
    const expiresAt = view.refreshExpiresAt == null ? null : Date.parse(view.refreshExpiresAt);
    if (expiresAt != null && Number.isFinite(expiresAt) && expiresAt > now) lines.push(`   授權：有效，到 ${taipeiTime(expiresAt)}（還有 ${span(expiresAt - now)}）。到期前請用同一個老師帳號按「重新連接」。`);
    const space = view.check?.space;
    if (space && space.limit != null) lines.push(`   剩餘空間：${gigabytes(Math.max(0, space.limit - space.usage))}，大約還能存 ${Math.floor(Math.max(0, space.limit - space.usage) / WATCH.lessonBytes)} 堂 2 小時的課。`);
    else if (space && space.limit == null) lines.push('   剩餘空間：這個帳號沒有容量上限。');
  }
  for (const problem of problems) lines.push(`   需要處理：${problem.text}${problem.action}`);
  return lines.length ? lines : ['   這次沒有取得雲端硬碟的狀態。'];
}
