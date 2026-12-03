import { describe, expect, test } from "vitest";

// Recording watch (2026-12-04; the user: 「自動重試＋異常通知＋定期檢查」, and 「我尤其建議加入冪等性
// （Idempotency）。否則 Zoom Webhook 重複觸發，加上背景排程同時執行，很容易造成重複上傳或重複通知」).
// Synthetic only: the stand-ins of fakes.mjs (a classroom store, Drive, and a mail service that, like
// Resend, sends a key once). The PostgreSQL store is held to the same rules (store-contract.mjs) and
// to two and three watches at once on separate connections in tests/recording-watch/postgres.test.mjs.

const { runRecordingWatch, AUTO_RETRY, DRIVE_MARK } = await import("../../lib/recording-watch/watch.mjs");
const { createMemoryStore } = await import("../../lib/recording-watch/store-memory.mjs");
const { anomalyNotices, summaryWindow, driveProblems, lessonTimes, taipeiDate, WATCH, DAY_MS, HOUR_MS, MINUTE_MS } = await import("../../lib/recording-watch/plan.mjs");
const { sendNotice, idempotencyKeyOf, RETRY_AFTER_MS } = await import("../../lib/recording-watch/send.mjs");
const { mailSettings, noticeRecipients } = await import("../../lib/recording-watch/switches.mjs");
const { ENV, T, iso, STUDENTS, lessonAt, fileRow, anomaly, classroomOf, mailService, driveOf } = await import("./fakes.mjs");
const { STORE_CONTRACT } = await import("./store-contract.mjs");
const { threeWatchesAtOnce } = await import("./scenarios.mjs");

// A failed filing no retry can help (the file is gone from Zoom): told after the usual 15 minutes.
const goneFromZoom = () => fileRow("F1", "L1", "FAILED", { job: { status: "dead", attempts: 1, error: "VENDOR_FILE_GONE: Zoom answered 404", blockedReason: null } });

function watch({ classroom, outbox, mail, now, env = ENV, drive = null, driveView = null, workerId = "w1", isDeleted } = {}) {
  return runRecordingWatch({ classroom, outbox, drive, driveView, roomName: async lesson => lesson.room, ...(isDeleted ? { isDeleted } : {}), now, env, fetchImpl: mail.fetchImpl, workerId });
}
const noPrivateWords = text => {
  for (const name of [...STUDENTS, ...STUDENTS.map(name => name.replace(" ", ""))]) expect(text).not.toContain(name);
  expect(text).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  expect(text).not.toMatch(/https?:\/\//);
};

describe("recording watch: the outbox in memory keeps the same rules as in PostgreSQL", () => {
  for (const [name, check] of STORE_CONTRACT) test(`RW-0: ${name}`, () => check(createMemoryStore()));
});

describe("recording watch: switch and settings", () => {
  test("RW-1: off unless set to exactly \"on\"; when off, nothing is read, queued or sent", async () => {
    const untouchable = new Proxy({}, { get: () => { throw new Error("the classroom was read while the watch is off"); } });
    const mail = mailService();
    for (const value of [undefined, "", "ON", "1", "true"]) {
      expect(await watch({ classroom: untouchable, outbox: untouchable, mail, now: T, env: { ...ENV, CLASSROOM_RECORDING_WATCH: value } })).toEqual({ on: false });
    }
    expect(mail.calls).toEqual([]);
  });

  test("RW-2: the recipients come only from CLASSROOM_NOTICE_TO; one bad entry stops them all (a typo must not drop someone)", () => {
    expect(noticeRecipients({ CLASSROOM_NOTICE_TO: "A@Example.test, b@example.test,a@example.test" })).toEqual(["a@example.test", "b@example.test"]);
    expect(noticeRecipients({ CLASSROOM_NOTICE_TO: "a@example.test, not-an-address" })).toEqual([]);
    expect(noticeRecipients({})).toEqual([]);
    expect(noticeRecipients({ CLASSROOM_NOTICE_TO: Array.from({ length: 6 }, (_, index) => `p${index}@example.test`).join(",") })).toEqual([]);
    expect(mailSettings({ ...ENV, CLASSROOM_NOTICE_TO: "" })).toEqual({ ok: false, missing: ["CLASSROOM_NOTICE_TO"] });
    expect(mailSettings({})).toEqual({ ok: false, missing: ["RESEND_API_KEY", "ACADEMY_INQUIRY_FROM", "CLASSROOM_NOTICE_TO"] });
    expect(mailSettings(ENV).ok).toBe(true);
  });
});

describe("recording watch: problems the overview marks as errors", () => {
  test("RW-3: told once, after 15 minutes, whatever the number of watches at the same moment and after", async () => {
    const classroom = classroomOf({ lessons: [lessonAt("L1", "Room2", T - 2 * HOUR_MS)], rows: [goneFromZoom()], anomalies: [anomaly("L1", "FILING_FAILED", T)] });
    const outbox = createMemoryStore();
    const mail = mailService();
    expect((await watch({ classroom, outbox, mail, now: T + 14 * MINUTE_MS })).queued).toBe(0);
    const at = T + 16 * MINUTE_MS;
    // Three passes at once (the database's schedule overlapping itself) and two more later.
    const results = await Promise.all(["a", "b", "c"].map(workerId => watch({ classroom, outbox, mail, now: at, workerId })));
    expect(results.reduce((sum, result) => sum + result.queued, 0)).toBe(1);
    await watch({ classroom, outbox, mail, now: at + 5 * MINUTE_MS });
    await watch({ classroom, outbox, mail, now: at + 10 * MINUTE_MS });
    expect(mail.deliveries).toHaveLength(1);
    const [email] = mail.deliveries;
    expect(email.key).toBe(idempotencyKeyOf(`anomaly:L1:FILING_FAILED:${T}`));
    expect(email.to).toEqual(["owner@example.test", "team@example.test"]);
    expect(email.subject).toBe("[iHear 線上教室] Room2：歸檔失敗");
    expect(email.text).toContain("教室：Room2");
    expect(email.text).toContain(`上課時間：${lessonTimes(T - 2 * HOUR_MS, T)}`);
    expect(email.text).toContain("原因：視訊服務上已沒有這個錄影檔");
    expect(email.text).toContain("網站的自動再試已經用完或幫不上忙");
    expect(email.text).not.toContain("重新歸檔");
    noPrivateWords(email.subject + email.text);
    expect(await outbox.counts()).toEqual({ pending: 0, sending: 0, sent: 1, dead: 0 });
  });

  test("RW-4: an answer lost after the service accepted the e-mail: sent again under the same key, delivered once", async () => {
    const paused = fileRow("F1", "L1", "PENDING", { job: { status: "blocked", attempts: 1, error: null, blockedReason: "DRIVE_QUOTA" } });
    const classroom = classroomOf({ lessons: [lessonAt("L1", "Room2", T - 2 * HOUR_MS)], rows: [paused], anomalies: [anomaly("L1", "FILING_BLOCKED", T)] });
    const outbox = createMemoryStore();
    const mail = mailService();
    mail.script.push({ loseAnswer: true });
    const first = await watch({ classroom, outbox, mail, now: T + 20 * MINUTE_MS });
    expect([first.sent, first.retrying]).toEqual([0, 1]);
    // Not before its wait (1 minute), then once more under the same key: the service answers as the first time.
    expect((await watch({ classroom, outbox, mail, now: T + 20 * MINUTE_MS + 30_000 })).sent).toBe(0);
    expect((await watch({ classroom, outbox, mail, now: T + 22 * MINUTE_MS })).sent).toBe(1);
    expect(mail.calls.map(call => call.key)).toEqual([idempotencyKeyOf(`anomaly:L1:FILING_BLOCKED:${T}`), idempotencyKeyOf(`anomaly:L1:FILING_BLOCKED:${T}`)]);
    expect(mail.calls[0].body).toEqual(mail.calls[1].body);
    expect(mail.deliveries).toHaveLength(1);
    const stored = await outbox.notice(`anomaly:L1:FILING_BLOCKED:${T}`);
    expect([stored.status, stored.messageId, stored.attempts]).toEqual(["sent", "msg-1", 2]);
  });

  test("RW-5: a sender stopped mid-way (no answer, no settling): after its lease another sends it, once; the stopped one can no longer settle", async () => {
    const outbox = createMemoryStore();
    await outbox.enqueue([{ key: "anomaly:L1:FILING_FAILED:1", kind: "anomaly", lessonId: "L1", subject: "s", body: "b" }], T);
    const stopped = await outbox.claim({ workerId: "stopped", now: T, leaseMs: 2 * MINUTE_MS });
    expect(await outbox.claim({ workerId: "other", now: T + MINUTE_MS, leaseMs: 2 * MINUTE_MS })).toBeNull();
    const taken = await outbox.claim({ workerId: "other", now: T + 2 * MINUTE_MS, leaseMs: 2 * MINUTE_MS });
    expect(taken.leaseVersion).toBe(stopped.leaseVersion + 1);
    expect(await outbox.settle({ key: stopped.notice.key, leaseVersion: stopped.leaseVersion, now: T + 3 * MINUTE_MS, status: "sent" })).toBe(false);
    expect(await outbox.settle({ key: taken.notice.key, leaseVersion: taken.leaseVersion, now: T + 3 * MINUTE_MS, status: "sent", messageId: "m" })).toBe(true);
    expect(await outbox.settle({ key: taken.notice.key, leaseVersion: taken.leaseVersion, now: T + 3 * MINUTE_MS, status: "dead" })).toBe(false);
    expect((await outbox.notice("anomaly:L1:FILING_FAILED:1")).status).toBe("sent");
  });

  test("RW-6: then one reminder a day, three at most; none once marked handled or solved; warnings and old problems never", () => {
    const due = (list, now) => anomalyNotices({ anomalies: list, now }).map(notice => notice.key);
    const open = anomaly("L1", "FILING_DELAYED", T);
    expect(due([open], T + 10 * MINUTE_MS)).toEqual([]);
    expect(due([open], T + HOUR_MS)).toEqual([`anomaly:L1:FILING_DELAYED:${T}`]);
    expect(due([open], T + DAY_MS + HOUR_MS)).toEqual([`reminder:L1:FILING_DELAYED:${T}:1`]);
    expect(due([open], T + 2 * DAY_MS + HOUR_MS)).toEqual([`reminder:L1:FILING_DELAYED:${T}:2`]);
    expect(due([open], T + 3 * DAY_MS + HOUR_MS)).toEqual([`reminder:L1:FILING_DELAYED:${T}:3`]);
    // Day 4 and after: the third reminder's key again, which was sent already.
    expect(due([open], T + 5 * DAY_MS)).toEqual([`reminder:L1:FILING_DELAYED:${T}:3`]);
    expect(due([{ ...open, acknowledgedAt: T + HOUR_MS }], T + DAY_MS + HOUR_MS)).toEqual([]);
    // Handled before it came back: the new occurrence counts again.
    expect(due([{ ...open, openedAt: T + 2 * HOUR_MS, acknowledgedAt: T + HOUR_MS }], T + 3 * HOUR_MS)).toEqual([`anomaly:L1:FILING_DELAYED:${T + 2 * HOUR_MS}`]);
    expect(due([{ ...open, resolvedAt: T + HOUR_MS }], T + 2 * HOUR_MS)).toEqual([]);
    expect(due([{ ...open, severity: "warning" }], T + 2 * HOUR_MS)).toEqual([]);
    // Only recordings and their filing: attendance, quality and who is in the room stay on the owners' page.
    for (const code of ["TUTOR_ABSENT", "UNKNOWN_PARTICIPANT", "SESSION_END_UNCONFIRMED", "OLD_ROOM_SUSPECT", "SESSION_REJECTED"]) expect(due([{ ...open, code }], T + 2 * HOUR_MS)).toEqual([]);
    expect(due([{ ...open, code: "LESSON_END_STOP_UNCONFIRMED" }], T + 2 * HOUR_MS)).toEqual([`anomaly:L1:LESSON_END_STOP_UNCONFIRMED:${T}`]);
    expect(due([open], T + WATCH.lookBackMs + MINUTE_MS)).toEqual([]);
  });

  test("RW-7: a reminder says how long it has been, and is a new key (so it is one more e-mail, not a repeat)", async () => {
    const classroom = classroomOf({ lessons: [lessonAt("L1", "Room2", T - 2 * HOUR_MS)], anomalies: [anomaly("L1", "FILE_OVERDUE", T)] });
    const outbox = createMemoryStore();
    const mail = mailService();
    await watch({ classroom, outbox, mail, now: T + HOUR_MS });
    await watch({ classroom, outbox, mail, now: T + DAY_MS + 2 * HOUR_MS });
    await watch({ classroom, outbox, mail, now: T + DAY_MS + 3 * HOUR_MS });
    expect(mail.deliveries.map(email => email.subject)).toEqual(["[iHear 線上教室] Room2：錄影檔逾時未到", "[iHear 線上教室] 提醒：Room2「錄影檔逾時未到」還沒解決（已 1 天）"]);
    expect(mail.deliveries[1].text).toContain("最多提醒一次、最多 3 次");
  });
});

describe("recording watch: automatic retries", () => {
  const failed = (reason, extra = {}) => fileRow("F1", "L1", "FAILED", { job: { status: "dead", attempts: 5, error: `${reason}: Zoom answered 503`, blockedReason: null }, ...extra });

  test("RW-8: a passing failure is filed again through the owners' retry, by one watch only, 6 hours apart, 3 times at most", async () => {
    const row = failed("TRANSIENT");
    const classroom = classroomOf({ lessons: [lessonAt("L1", "Room2", T - 2 * HOUR_MS)], rows: [row] });
    const outbox = createMemoryStore();
    const mail = mailService();
    const results = await Promise.all(["a", "b"].map(workerId => watch({ classroom, outbox, mail, now: T, workerId })));
    expect(results.map(result => result.autoRetried).sort()).toEqual([0, 1]);
    expect(classroom.requeues).toHaveLength(1);
    expect(classroom.events.map(event => event.key)).toEqual(["p1.filing_retry:F1:auto:1"]);
    expect(classroom.events[0]).toMatchObject({ type: "p1.filing_retry", actor: "automatic-retry", providerFileId: "F1" });
    // It failed again at once; not before 6 hours.
    Object.assign(row, failed("TRANSIENT"));
    expect((await watch({ classroom, outbox, mail, now: T + 5 * HOUR_MS })).autoRetried).toBe(0);
    expect((await watch({ classroom, outbox, mail, now: T + 6 * HOUR_MS })).autoRetried).toBe(1);
    Object.assign(row, failed("RATE_LIMITED"));
    expect((await watch({ classroom, outbox, mail, now: T + 12 * HOUR_MS })).autoRetried).toBe(1);
    Object.assign(row, failed("TRANSIENT"));
    expect((await watch({ classroom, outbox, mail, now: T + 30 * HOUR_MS })).autoRetried).toBe(0);
    expect(classroom.requeues).toHaveLength(AUTO_RETRY.rounds);
    expect((await outbox.marks(["F1"])).get("F1").autoRetries).toBe(3);
  });

  test("RW-9: never for a failure retrying cannot change, a held recording, one deleted under the retention period, or one not failed", async () => {
    const rows = [
      failed("VENDOR_FILE_GONE"),
      { ...failed("SIZE_MISMATCH"), record: { ...failed("SIZE_MISMATCH").record, providerFileId: "F2" } },
      { ...failed("TRANSIENT"), record: { ...failed("TRANSIENT").record, providerFileId: "F3", hold: "UNKNOWN_PARTICIPANT" } },
      { ...failed("TRANSIENT"), record: { ...failed("TRANSIENT").record, providerFileId: "F4" }, retention: [{ type: "deleted" }] },
      fileRow("F5", "L1", "PENDING", { job: { status: "pending", attempts: 1, error: "TRANSIENT: busy", blockedReason: null } }),
      fileRow("F6", "L1", "STORED", { driveFileId: "D6" }),
    ];
    const classroom = classroomOf({ lessons: [lessonAt("L1", "Room2", T - 2 * HOUR_MS)], rows });
    const result = await watch({ classroom, outbox: createMemoryStore(), mail: mailService(), now: T, isDeleted: row => row.retention.length > 0 });
    expect(result.autoRetried).toBe(0);
    expect(classroom.requeues).toEqual([]);
  });
});

describe("recording watch: a failed filing is told once the automatic retries cannot help", () => {
  test("RW-20: a passing failure: no e-mail while retries are left (or one was just taken); told once they are used up, with its reason", async () => {
    const row = fileRow("F1", "L1", "FAILED", { job: { status: "dead", attempts: 5, error: "TRANSIENT: Drive answered 503", blockedReason: null } });
    const problem = anomaly("L1", "FILING_FAILED", T);
    const classroom = classroomOf({ lessons: [lessonAt("L1", "Room2", T - 2 * HOUR_MS)], rows: [row], anomalies: [problem] });
    const outbox = createMemoryStore();
    const mail = mailService();
    const told = () => mail.deliveries.filter(email => !email.key.includes("summary:"));
    const failAgain = openedAt => { row.record.status = "FAILED"; row.job = { status: "dead", attempts: 5, error: "TRANSIENT: Drive answered 503", blockedReason: null }; problem.openedAt = openedAt; };
    // Round 1 at once; it fails again; during the 6 hours' wait nothing is sent.
    expect((await watch({ classroom, outbox, mail, now: T + 20 * MINUTE_MS })).autoRetried).toBe(1);
    failAgain(T + HOUR_MS);
    await watch({ classroom, outbox, mail, now: T + 2 * HOUR_MS });
    // Round 2, round 3 (the last, taken in the same pass as the problem is still open: not told yet).
    expect((await watch({ classroom, outbox, mail, now: T + 6 * HOUR_MS + 20 * MINUTE_MS })).autoRetried).toBe(1);
    failAgain(T + 7 * HOUR_MS);
    expect((await watch({ classroom, outbox, mail, now: T + 12 * HOUR_MS + 20 * MINUTE_MS })).autoRetried).toBe(1);
    expect(told()).toEqual([]);
    // The third retry fails too: told once, with what happened.
    failAgain(T + 13 * HOUR_MS);
    await watch({ classroom, outbox, mail, now: T + 13 * HOUR_MS + 20 * MINUTE_MS });
    await watch({ classroom, outbox, mail, now: T + 13 * HOUR_MS + 25 * MINUTE_MS });
    expect(told().map(email => email.key)).toEqual([idempotencyKeyOf(`anomaly:L1:FILING_FAILED:${T + 13 * HOUR_MS}`)]);
    expect(told()[0].text).toContain("原因：網路或服務暫時出錯");
    expect(classroom.requeues).toHaveLength(3);
    // The day's summary (due from 09:00) said it was being retried.
    const summary = mail.deliveries.find(email => email.key === idempotencyKeyOf("summary:2026-12-04"));
    expect(summary.text).toContain("   第 1 段：存檔失敗（網路或服務暫時出錯；網站會自動再試）");
  });

  test("RW-21: a failure retrying cannot help is told after the usual 15 minutes, with its reason; a paused filing with the pause's reason", async () => {
    const rows = [
      fileRow("F1", "L1", "FAILED", { job: { status: "dead", attempts: 1, error: "VENDOR_FILE_GONE: Zoom answered 404", blockedReason: null } }),
      fileRow("F2", "L2", "PENDING", { job: { status: "blocked", attempts: 1, error: null, blockedReason: "DRIVE_QUOTA" } }),
    ];
    const classroom = classroomOf({ lessons: [lessonAt("L1", "Room2", T - 2 * HOUR_MS), lessonAt("L2", "Room3", T - 2 * HOUR_MS)], rows, anomalies: [anomaly("L1", "FILING_FAILED", T), anomaly("L2", "FILING_BLOCKED", T)] });
    const mail = mailService();
    const result = await watch({ classroom, outbox: createMemoryStore(), mail, now: T + 16 * MINUTE_MS });
    expect(result.autoRetried).toBe(0);
    const byRoom = Object.fromEntries(mail.deliveries.map(email => [email.subject, email.text]));
    expect(byRoom["[iHear 線上教室] Room2：歸檔失敗"]).toContain("原因：視訊服務上已沒有這個錄影檔");
    expect(byRoom["[iHear 線上教室] Room3：歸檔暫停（需管理員處理）"]).toContain("原因：雲端硬碟空間不足");
    for (const email of mail.deliveries) noPrivateWords(email.subject + email.text);
  });

  test("RW-23: a filing problem the overview has not caught up with yet is not told: filed again since, or no longer paused", async () => {
    // The overview's problems are brought up to date by the tick; the recordings, read now, say otherwise.
    const start = Date.UTC(2026, 11, 3, 14, 0);
    const opened = start + 3 * HOUR_MS;
    const lessons = [lessonAt("L1", "Room2", start), lessonAt("L2", "Room3", start), lessonAt("L3", "Room4", start)];
    const rows = [
      // L1: failed, then filed again (by a retry the overview has not seen yet).
      fileRow("F1", "L1", "PENDING", { job: { status: "pending", attempts: 0, error: null, blockedReason: null } }),
      // L2: was paused, now filed.
      fileRow("F2", "L2", "STORED", { driveFileId: "D2" }),
      // L3: failed, as read now: told as usual.
      fileRow("F3", "L3", "FAILED", { job: { status: "dead", attempts: 1, error: "VENDOR_FILE_GONE: Zoom answered 404", blockedReason: null } }),
    ];
    const classroom = classroomOf({ lessons, rows, anomalies: [anomaly("L1", "FILING_FAILED", opened), anomaly("L2", "FILING_BLOCKED", opened), anomaly("L3", "FILING_FAILED", opened)] });
    const mail = mailService();
    // 2026-12-04 09:05 in Taipei: the notices and the day's summary are all due.
    await watch({ classroom, outbox: createMemoryStore(), mail, now: Date.UTC(2026, 11, 4, 1, 5) });
    expect(mail.deliveries.map(email => email.key).sort()).toEqual([idempotencyKeyOf(`anomaly:L3:FILING_FAILED:${opened}`), idempotencyKeyOf("summary:2026-12-04")].sort());
    const summary = mail.deliveries.find(email => email.key === idempotencyKeyOf("summary:2026-12-04"));
    expect(summary.subject).toBe("iHear 線上教室每日摘要 12/04：有 1 堂課的錄影要處理");
    expect(summary.text).toMatch(/Room4｜[^\n]*：歸檔失敗/);
    expect(summary.text).not.toMatch(/Room2｜[^\n]*：歸檔/);
    expect(summary.text).not.toMatch(/Room3｜[^\n]*：歸檔/);
  });
});

describe("recording watch: three whole watches at once (the same scenario as PG-6 on PostgreSQL)", () => {
  test("RW-22: one retry taken, each e-mail queued and sent once, and nothing new from a later watch", async () => {
    const outbox = createMemoryStore();
    const { counts } = await threeWatchesAtOnce({ outboxes: [outbox, outbox, outbox], later: outbox });
    expect(counts).toEqual({ pending: 0, sending: 0, sent: 2, dead: 0 });
  });
});

describe("recording watch: the daily look at the filed copies", () => {
  test("RW-10: a copy found as filed is noted; a missing one is told once (never uploaded again); looked at once a day", async () => {
    const rows = [fileRow("F1", "L1", "STORED", { driveFileId: "D1" }), fileRow("F2", "L1", "STORED", { driveFileId: "D2" }), fileRow("F3", "L1", "QUARANTINED", { driveFileId: "D3", size: 500 })];
    const classroom = classroomOf({ lessons: [lessonAt("L1", "Room2", T - 2 * HOUR_MS)], rows });
    const drive = driveOf({ D1: { id: "D1", size: 1000, trashed: false }, D3: { id: "D3", size: 499, trashed: false } });
    const outbox = createMemoryStore();
    const mail = mailService();
    const copyMails = () => mail.deliveries.filter(email => email.key.startsWith(idempotencyKeyOf("copy:")));
    const first = await watch({ classroom, outbox, mail, now: T, drive });
    expect([first.copiesChecked, first.copyProblems]).toEqual([3, 2]);
    const marks = await outbox.marks(["F1", "F2", "F3"]);
    expect([...marks.values()].map(mark => mark.copyState)).toEqual(["present", "missing", "changed"]);
    expect(mail.deliveries).toHaveLength(2);
    expect(copyMails().map(email => email.subject)).toEqual(["[iHear 線上教室] Drive 裡的錄影有問題：Room2 12/03 22:00", "[iHear 線上教室] Drive 裡的錄影有問題：Room2 12/03 22:00"]);
    expect(copyMails().map(email => email.text).join("\n")).toContain("網站不會自動重新上傳");
    for (const email of mail.deliveries) noPrivateWords(email.subject + email.text);
    expect(copyMails().map(email => /錄影：第 (\d) 段/.exec(email.text)?.[1]).sort()).toEqual(["2", "3"]);
    // Within the day: Drive is not asked again and nothing more is sent about the copies; the day's
    // summary (due from 09:00) lists them as still open, and counts them as one lesson to handle.
    await watch({ classroom, outbox, mail, now: T + 12 * HOUR_MS, drive });
    expect(drive.asked).toHaveLength(3);
    expect(copyMails()).toHaveLength(2);
    const summary = mail.deliveries.find(email => email.key === idempotencyKeyOf("summary:2026-12-04"));
    expect(summary.subject).toBe("iHear 線上教室每日摘要 12/04：有 1 堂課的錄影要處理");
    expect(summary.text).toContain("   第 1 段：已存進 Drive（已確認還在）");
    expect(summary.text).toContain("   第 2 段：Drive 裡找不到");
    expect(summary.text).toContain("Room2｜12/03 22:00（台北）：Drive 裡找不到一段錄影（已 12 小時）");
    expect(summary.text).toContain("Room2｜12/03 22:00（台北）：Drive 裡的一段錄影和存進去時不一樣（已 12 小時）");
    noPrivateWords(summary.subject + summary.text);
    // A day later still missing: the same occurrence, no new e-mail; found again: cleared.
    drive.asked.length = 0;
    await watch({ classroom, outbox, mail, now: T + DAY_MS, drive });
    expect(drive.asked.sort()).toEqual(["D1", "D2", "D3"]);
    expect(copyMails()).toHaveLength(2);
    const back = driveOf({ D1: { id: "D1", size: 1000 }, D2: { id: "D2", size: 1000 }, D3: { id: "D3", size: 500 } });
    await watch({ classroom, outbox, mail, now: T + 2 * DAY_MS, drive: back });
    expect([...(await outbox.marks(["F1", "F2", "F3"])).values()].map(mark => [mark.copyState, mark.missingSince])).toEqual([["present", null], ["present", null], ["present", null]]);
    expect(classroom.requeues).toEqual([]);
  });

  test("RW-11: when Drive cannot be asked (no access), nothing is concluded and nothing is sent about copies", async () => {
    const classroom = classroomOf({ lessons: [lessonAt("L1", "Room2", T - 2 * HOUR_MS)], rows: [fileRow("F1", "L1", "STORED", { driveFileId: "D1" })] });
    const outbox = createMemoryStore();
    const mail = mailService();
    const result = await watch({ classroom, outbox, mail, now: T, drive: driveOf({}, { fail: true }) });
    expect([result.copiesChecked, result.copyProblems]).toEqual([0, 0]);
    expect((await outbox.marks(["F1"])).size).toBe(0);
    expect(mail.deliveries).toEqual([]);
  });
});

describe("recording watch: the Drive grant", () => {
  const connected = (expiresAt, space = { limit: 15 * 1024 ** 3, usage: 2 * 1024 ** 3 }, check = {}) => ({ state: "connected", refreshExpiresAt: iso(expiresAt), check: { token: "ok", folder: "ok", sharing: "private", space, ...check } });

  test("RW-12: what the Drive card warns about, in the same words' sense", () => {
    expect(driveProblems({ view: connected(T + 5 * DAY_MS), now: T })).toEqual([]);
    expect(driveProblems({ view: connected(T + 30 * HOUR_MS), now: T }).map(problem => problem.code)).toEqual(["EXPIRING"]);
    expect(driveProblems({ view: connected(T - HOUR_MS, undefined, { token: "refused" }), now: T }).map(problem => problem.code)).toEqual(["EXPIRED"]);
    expect(driveProblems({ view: connected(T + 5 * DAY_MS, { limit: 15 * 1024 ** 3, usage: 15 * 1024 ** 3 - 500 * 1024 ** 2 }), now: T }).map(problem => problem.code)).toEqual(["SPACE_LOW"]);
    expect(driveProblems({ view: connected(T + 5 * DAY_MS, undefined, { folder: "missing", sharing: "blocked" }), now: T }).map(problem => problem.code)).toEqual(["FOLDER_MISSING", "SHARED"]);
    expect(driveProblems({ view: { state: "removed", refreshExpiresAt: null }, now: T }).map(problem => problem.code)).toEqual(["NOT_CONNECTED"]);
    expect(driveProblems({ view: null, now: T })).toEqual([]);
  });

  test("RW-13: one Drive e-mail a day at most while something is wrong; the grant is looked at once an hour", async () => {
    const classroom = classroomOf();
    const outbox = createMemoryStore();
    const mail = mailService();
    let looks = 0;
    const driveView = async () => { looks += 1; return connected(T + 30 * HOUR_MS); };
    await watch({ classroom, outbox, mail, now: T, driveView });
    await watch({ classroom, outbox, mail, now: T + 5 * MINUTE_MS, driveView });
    await watch({ classroom, outbox, mail, now: T + 70 * MINUTE_MS, driveView });
    expect(looks).toBe(1);
    expect(mail.deliveries.map(email => email.subject)).toEqual(["[iHear 線上教室] Google 雲端硬碟需要處理：授權快到期"]);
    expect(mail.deliveries[0].text).toContain("「同一個」Google 帳號");
    noPrivateWords(mail.deliveries[0].text);
    // The next day in Taiwan (after the summary hour, so the summary goes too): one more.
    const nextDay = T + DAY_MS + 10 * HOUR_MS;
    expect(taipeiDate(nextDay)).toBe("2026-12-05");
    await watch({ classroom, outbox, mail, now: nextDay, driveView: async () => connected(T + 30 * HOUR_MS) });
    expect(mail.deliveries.filter(email => email.subject.includes("Google 雲端硬碟需要處理"))).toHaveLength(2);
    expect((await outbox.marks([DRIVE_MARK])).get(DRIVE_MARK).checkedAt).toBe(nextDay);
  });
});

describe("recording watch: the daily summary", () => {
  test("RW-14: none before 09:00 Taiwan time; one after it, once a day, covering the 24 hours before 09:00", async () => {
    const lessons = [lessonAt("L1", "Room2", Date.UTC(2026, 11, 3, 14, 0)), lessonAt("L2", "Classroom1", Date.UTC(2026, 11, 3, 15, 0), 17), lessonAt("L0", "Room9", Date.UTC(2026, 11, 2, 14, 0))];
    const rows = [
      fileRow("F1", "L1", "STORED", { driveFileId: "D1" }),
      fileRow("F2", "L2", "PENDING", { job: { status: "running", attempts: 1, error: null, blockedReason: null } }),
      fileRow("F0", "L0", "STORED", { driveFileId: "D0" }),
    ];
    const classroom = classroomOf({ lessons, rows });
    const outbox = createMemoryStore();
    const mail = mailService();
    const before = Date.UTC(2026, 11, 4, 0, 55);
    expect(summaryWindow(before).due).toBe(false);
    await watch({ classroom, outbox, mail, now: before });
    expect(mail.deliveries).toEqual([]);
    const after = Date.UTC(2026, 11, 4, 1, 5);
    await Promise.all(["a", "b"].map(workerId => watch({ classroom, outbox, mail, now: after, workerId })));
    await watch({ classroom, outbox, mail, now: after + 3 * HOUR_MS });
    expect(mail.deliveries).toHaveLength(1);
    const [summary] = mail.deliveries;
    expect(summary.key).toBe(idempotencyKeyOf("summary:2026-12-04"));
    expect(summary.subject).toBe("iHear 線上教室每日摘要 12/04：2 堂課，1 段錄影還在存檔中");
    expect(summary.text).toContain("期間：12/03 09:00（台北時間） 到 12/04 09:00（台北時間）");
    expect(summary.text).toContain(`1. Room2｜${lessonTimes(Date.UTC(2026, 11, 3, 14, 0), Date.UTC(2026, 11, 3, 16, 0))}`);
    expect(summary.text).toContain("   第 1 段：已存進 Drive");
    expect(summary.text).toContain("2. Classroom1｜");
    expect(summary.text).toContain("   第 1 段：存檔中（正在搬到 Drive）");
    expect(summary.text).not.toContain("Room9");
    expect(summary.text).toContain("如果哪天沒有收到這封摘要");
    noPrivateWords(summary.subject + summary.text);
    // The next day: a new one.
    await watch({ classroom, outbox, mail, now: after + DAY_MS });
    expect(mail.deliveries.map(email => email.key)).toEqual([idempotencyKeyOf("summary:2026-12-04"), idempotencyKeyOf("summary:2026-12-05")]);
    expect(mail.deliveries[1].subject).toBe("iHear 線上教室每日摘要 12/05：過去 24 小時沒有上課");
  });

  test("RW-15: problems still open are listed and counted; the Drive grant's end and space are given", async () => {
    const lessons = [lessonAt("L1", "Room2", Date.UTC(2026, 11, 3, 14, 0))];
    const rows = [fileRow("F1", "L1", "FAILED", { job: { status: "dead", attempts: 5, error: "TRANSIENT: busy", blockedReason: null } })];
    const anomalies = [anomaly("L1", "FILING_FAILED", Date.UTC(2026, 11, 3, 18, 0))];
    const classroom = classroomOf({ lessons, rows, anomalies });
    const outbox = createMemoryStore();
    const mail = mailService();
    const now = Date.UTC(2026, 11, 4, 1, 5);
    // The three automatic retries were taken earlier: none is left for this pass.
    await outbox.takeAutoRetry({ id: "F1", expected: 0, now: now - 7 * HOUR_MS, minGapMs: AUTO_RETRY.gapMs });
    await outbox.takeAutoRetry({ id: "F1", expected: 1, now: now - HOUR_MS, minGapMs: 0 });
    await outbox.takeAutoRetry({ id: "F1", expected: 2, now: now - HOUR_MS, minGapMs: 0 });
    const driveView = async () => ({ state: "connected", refreshExpiresAt: iso(Date.UTC(2026, 11, 9, 18, 7)), check: { token: "ok", folder: "ok", sharing: "private", space: { limit: 15 * 1024 ** 3, usage: 3 * 1024 ** 3 } } });
    await watch({ classroom, outbox, mail, now, driveView });
    const summary = mail.deliveries.find(email => email.key === idempotencyKeyOf("summary:2026-12-04"));
    // The failed recording and the overview's problem for its lesson are one thing to handle.
    expect(summary.subject).toBe("iHear 線上教室每日摘要 12/04：有 1 堂課的錄影要處理");
    expect(summary.text).toContain("   第 1 段：存檔失敗，需要處理（網路或服務暫時出錯）");
    expect(summary.text).toContain("1. Room2｜12/03 22:00（台北）：歸檔失敗（已 7 小時）");
    expect(summary.text).toContain("授權：有效，到 12/10 02:07（台北時間）（還有 5 天）");
    expect(summary.text).toContain("剩餘空間：12.0 GB，大約還能存 61 堂 2 小時的課");
  });

  test("RW-19: the subject also names trouble with Drive; a look at Drive that did not come back is said as such", async () => {
    const now = Date.UTC(2026, 11, 4, 1, 5);
    const mail = mailService();
    const expiring = async () => ({ state: "connected", refreshExpiresAt: iso(now + 10 * HOUR_MS), check: { token: "ok", folder: "ok", sharing: "private", space: { limit: 15 * 1024 ** 3, usage: 1024 ** 3 } } });
    await watch({ classroom: classroomOf(), outbox: createMemoryStore(), mail, now, driveView: expiring });
    const summary = mail.deliveries.find(email => email.key === idempotencyKeyOf("summary:2026-12-04"));
    expect(summary.subject).toBe("iHear 線上教室每日摘要 12/04：Google 雲端硬碟要處理");
    expect(summary.text).toContain("需要處理：Google 雲端硬碟的授權將在 12/04 19:05（台北時間） 到期（還有 10 小時）。");
    expect(mail.deliveries.map(email => email.key).sort()).toEqual([idempotencyKeyOf("drive:2026-12-04"), idempotencyKeyOf("summary:2026-12-04")]);
    const lost = mailService();
    await watch({ classroom: classroomOf(), outbox: createMemoryStore(), mail: lost, now, driveView: () => { throw new Error("no answer"); } });
    expect(lost.deliveries.map(email => email.key)).toEqual([idempotencyKeyOf("summary:2026-12-04")]);
    expect(lost.deliveries[0].subject).toBe("iHear 線上教室每日摘要 12/04：過去 24 小時沒有上課");
    expect(lost.deliveries[0].text).toContain("這次沒有取得 Google 雲端硬碟的狀態");
    expect(lost.deliveries[0].text).not.toContain("不是用老師授權");
  });
});

describe("recording watch: sending", () => {
  const notice = { key: "summary:2026-12-04", subject: "s", body: "b" };
  const mail = { apiKey: "k", from: "a@example.test", to: ["b@example.test"] };
  const answering = (status, body = {}, headers = {}) => async () => new Response(JSON.stringify(body), { status, headers });

  test("RW-16: every send carries the notice's key as the Idempotency-Key, and the answers map to sent, retry or dead", async () => {
    const seen = [];
    await sendNotice({ notice, mail, fetchImpl: async (url, init) => { seen.push([url, init.headers["Idempotency-Key"], init.redirect]); return new Response(JSON.stringify({ id: "x" }), { status: 200 }); } });
    expect(seen).toEqual([["https://api.resend.com/emails", "ihear-classroom/summary:2026-12-04", "error"]]);
    expect(await sendNotice({ notice, mail, fetchImpl: answering(200, { id: "abc" }) })).toEqual({ outcome: "sent", messageId: "abc" });
    expect(await sendNotice({ notice, mail, fetchImpl: answering(409, { name: "concurrent_idempotent_requests" }) })).toMatchObject({ outcome: "retry", retryAfterMs: 30_000 });
    expect(await sendNotice({ notice, mail, fetchImpl: answering(409, { name: "invalid_idempotent_request" }) })).toMatchObject({ outcome: "sent", messageId: null });
    expect(await sendNotice({ notice, mail, fetchImpl: answering(429, { name: "rate_limit_exceeded" }, { "retry-after": "20" }) })).toMatchObject({ outcome: "retry", retryAfterMs: 20_000 });
    expect(await sendNotice({ notice, mail, fetchImpl: answering(502) })).toMatchObject({ outcome: "retry" });
    expect(await sendNotice({ notice, mail, fetchImpl: answering(403, { name: "validation_error" }) })).toEqual({ outcome: "dead", error: "HTTP_403_validation_error" });
    expect(await sendNotice({ notice, mail, fetchImpl: async () => { throw Object.assign(new Error("t"), { name: "TimeoutError" }); } })).toEqual({ outcome: "retry", error: "TIMEOUT" });
  });

  test("RW-17: retries wait longer each time and stop within 8 hours (well inside the 24 hours the service remembers a key)", async () => {
    expect(RETRY_AFTER_MS.reduce((sum, wait) => sum + wait, 0)).toBeLessThan(8 * HOUR_MS);
    const classroom = classroomOf({ lessons: [lessonAt("L1", "Room2", T - 2 * HOUR_MS)], rows: [goneFromZoom()], anomalies: [anomaly("L1", "FILING_FAILED", T)] });
    const outbox = createMemoryStore();
    const service = mailService();
    let now = T + HOUR_MS;
    for (let index = 0; index <= RETRY_AFTER_MS.length; index += 1) service.script.push({ status: 503 });
    const waits = [];
    for (let index = 0; index <= RETRY_AFTER_MS.length; index += 1) {
      await watch({ classroom, outbox, mail: service, now });
      const stored = await outbox.notice(`anomaly:L1:FILING_FAILED:${T}`);
      if (stored.status === "pending") waits.push(stored.availableAt - now);
      now = stored.availableAt ?? now;
    }
    expect(waits).toEqual([...RETRY_AFTER_MS]);
    expect((await outbox.notice(`anomaly:L1:FILING_FAILED:${T}`)).status).toBe("dead");
    expect(service.deliveries).toEqual([]);
  });

  test("RW-18: without the mail settings the notices wait (the answer names the missing setting, never a value); later they go; after two days they lapse", async () => {
    const classroom = classroomOf({ lessons: [lessonAt("L1", "Room2", T - 2 * HOUR_MS)], rows: [goneFromZoom()], anomalies: [anomaly("L1", "FILING_FAILED", T)] });
    const outbox = createMemoryStore();
    const service = mailService();
    const waiting = await watch({ classroom, outbox, mail: service, now: T + HOUR_MS, env: { ...ENV, CLASSROOM_NOTICE_TO: "" } });
    expect([waiting.queued, waiting.sent, waiting.mail]).toEqual([1, 0, "waiting for CLASSROOM_NOTICE_TO"]);
    expect((await watch({ classroom, outbox, mail: service, now: T + 2 * HOUR_MS })).sent).toBe(1);

    const late = createMemoryStore();
    const lateMail = mailService();
    await watch({ classroom, outbox: late, mail: lateMail, now: T + HOUR_MS, env: { ...ENV, RESEND_API_KEY: "" } });
    const result = await watch({ classroom, outbox: late, mail: lateMail, now: T + HOUR_MS + 2 * DAY_MS + MINUTE_MS });
    expect(await late.notice(`anomaly:L1:FILING_FAILED:${T}`)).toMatchObject({ status: "dead", error: "EXPIRED" });
    // What is still true is told as it is now: that day's reminder, not the two-day-old first notice.
    expect([result.dead, result.sent]).toEqual([1, 1]);
    expect(lateMail.deliveries.map(email => email.key)).toEqual([idempotencyKeyOf(`reminder:L1:FILING_FAILED:${T}:2`)]);
  });
});
