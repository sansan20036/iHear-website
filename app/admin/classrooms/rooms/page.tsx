"use client";

import { useCallback, useEffect, useState } from "react";
import { useAdmin } from "../../admin-context";
import { TICK_EVERY_MS, useFilingTicker } from "../filing-ticker";
import { DriveCard } from "./drive-card";
import {
  bulkRange, exportInParts, generationsOf, labelsOfRange, linksCsv, linkStates, mergeMade, partOutcome, roomsToShow, rowsToExport, summaryOf,
  type MadeLink, type PartAnswer, type RoomLinkState,
} from "./room-links";

// Classroom 3.0 round 3 (2026-11-21): the fixed rooms, for owners (the iHear teacher). Each room has
// one link, shown once when the room is made or its link replaced. People who open it type a first
// name and wait here; the teacher lets each one in, or not, and may take a person out or end the
// room's lesson. A typed name is not an identity: recognize the person first.
//
// Many rooms (the teacher asked for 100, named Room1, Room2, …): rooms are made in bulk, their links
// come once as a list to download (made in this browser; never sent back, stored or logged), the
// list can be narrowed to the rooms with somebody, and every room's recording switch can be set at
// once where the site allows fixed rooms to record at all.
//
// Round 4 (2026-11-21): a bulk change whose answer never came (the connection dropped, a time-out, a
// server error) may still have changed rooms on the server. The links received are shown and kept
// at once; then the rooms are read again and every room asked about is said as it stands (link
// received, replaced again, replaced with no link received, unchanged, not made, not known yet).
// Nothing is sent again by itself: a person chooses what next, and the list only ever holds links
// that are the rooms' links now.

// student/boundBy/consent and members (Gate B, round 10): only where the site may record fixed rooms.
type Person = { request: string; name: string; at: string; code?: string | null; presence?: "in" | "out" | null; student?: string | null; boundBy?: string | null; consent?: string };
type Member = { code: string; name: string; passIssuedAt?: string };
type Room = {
  // form, capacity and minutes: the room's settings; the lesson's start, end and whether 30 more minutes
  // fit (the user, 2026-11-24).
  // entry (round 18): "direct" (in at once with a name) or "approval" (the owner lets them in).
  // tutorLinkGeneration (2026-11-29): the room's tutor link's version; 0 for a room made before tutor links.
  id: string; label: string; linkGeneration: number; tutorLinkGeneration?: number; capacity: number; form?: "one_to_one" | "group"; minutes?: number; entry?: "direct" | "approval"; disabled?: boolean;
  lesson: { lessonId: string; startedAt?: string; endsAt: string; extendable?: boolean } | null; waiting: Person[]; inRoom: Person[];
  // notice/now (2026-11-29): the room records with a notice (no list, no consents), and where its
  // recording stands in the lesson now or after its last one (lastLesson).
  recording?: { on: boolean; available: boolean; status?: string; label?: string; anomalies?: { code: string; severity: string }[]; consentLacking?: { inRoom: number; takenOut: string[] };
    notice?: boolean; now?: { state: "RECORDING" | "PROCESSING" | "STORED" | "FAILED" | "NONE"; files: number; stored: number }; lastLesson?: boolean }; members?: Member[];
};
// 2026-11-29 (notice only): where a room's recording stands, in the iHear teacher's words.
function recordingWords(now: { state: string; files: number; stored: number }) {
  if (now.state === "RECORDING") return "錄影中";
  if (now.state === "PROCESSING") return now.files ? `處理中（${now.files} 段，已存 ${now.stored} 段）` : "處理中（等 Zoom 處理完錄影）";
  if (now.state === "STORED") return `已存檔（${now.stored} 段）`;
  if (now.state === "FAILED") return "失敗：請到課堂異常頁面查看";
  return "沒有錄影";
}

// A room's link, or (Gate B) one student's own link: shown once.
// roomId (round 18d): the link was made from that room's card, and is shown there.
// tutor (2026-11-29): the link is the room's tutor link; tutorLink: a new room's tutor link, shown with
// the room's link in the same box.
type Shown = { room: string; link: string; student?: string; roomId?: string; tutor?: boolean; tutorLink?: string } | null;
// One list of links being gathered: the rooms it is about (asked, by name), each link's version
// before the first change (baseline), the newest link received per room (made), where each room
// stands (states), whether those states were read from the server after the last change (checked),
// and whether the list was downloaded since its last change.
type Run = { kind: "create" | "export"; asked: string[]; baseline: Record<string, number>; made: Record<string, MadeLink> };
type LinkList = (Run & { states: Record<string, RoomLinkState>; checked: boolean; downloaded: boolean }) | null;

// How long an answer is waited for before the outcome is taken as not known.
const ANSWER_WITHIN_MS = 90_000;
const READ_WITHIN_MS = 30_000;

const ERRORS: Record<string, string> = {
  NOT_FOUND: "固定教室目前沒有開啟（CLASSROOM_FIXED_ROOMS）。",
  INVALID_LABEL: "教室名稱請用英文字母和數字（可以有空格、. 和 '），最多 40 個字，不能有 - 或 _。",
  LABEL_TAKEN: "已經有同名的教室。",
  ROOM_FULL: "教室已經滿了（已到這間教室的人數上限）。",
  NOT_WAITING: "這位已經不在等待中，畫面已重新整理。",
  NOT_IN_ROOM: "這位已經不在教室裡，畫面已重新整理。",
  NO_LESSON: "這間教室現在沒有在上課。",
  TRY_AGAIN: "同時有很多變動，請再按一次。",
  OWNER_REQUIRED: "需要擁有者權限。",
  INVALID_BULK: "請填名稱開頭，以及從幾號到幾號（從 1 開始的整數）。",
  TOO_MANY: "一次最多 100 間。",
  DUPLICATE_LABEL: "名稱重複了。",
  NO_ROOMS: "還沒有固定教室。",
  NO_SUCH_ROOM: "找不到這間教室，畫面已重新整理。",
  CHANGED_CONCURRENTLY: "剛剛被別人改過了（連結、延長或教室設定），畫面已重新整理，請再看一次。",
  // The room's settings and its lesson's time (the user, 2026-11-24).
  INVALID_FORM: "請選擇「一對一」或「小組」。",
  INVALID_CAPACITY: "人數上限請填 2 到 10 的整數。",
  INVALID_MINUTES: "單堂時間請填 30 到 180 分鐘的整數。",
  INVALID_ENTRY: "請選擇「直接進入」或「老師讓他進入」。",
  EXTEND_LIMIT: "這次上課已經到最長 180 分鐘，不能再延長。",
  INVALID_SWITCH: "請選擇開啟或關閉。",
  RECORDING_NOT_AVAILABLE: "這個網站目前沒有開啟固定教室的錄影。",
  RECORDING_MAY_BE_ON: "這間教室可能正在錄影：請先結束這次上課，再關閉錄影。",
  ROOM_DISABLED: "這間教室停用中，不能讓人進來。要使用請先重新啟用。",
  LESSON_IN_PROGRESS: "這間教室正在上課：請先結束這次上課，再停用或刪除。",
  // 2026-12-03: a room is deleted once its last recording is in Drive.
  RECORDING_NOT_FILED: "這間教室上一次上課的錄影還在存進 Google 雲端硬碟：等卡片上顯示「已存檔」後再刪除。",
  NOT_SENT: "無法連線到伺服器，沒有送出任何變更。請確認網路後再試一次。",
  OUTCOME_UNKNOWN: "沒有收到伺服器的結果（連線中斷、逾時或伺服器錯誤）。伺服器可能已經改了其中一部分：請看下面每間教室的狀態。系統不會自己再送一次。",
  CHECK_FAILED: "無法連線到伺服器，還不能確認每間教室的狀態。請確認網路後再按一次「重新確認狀態」。",
  RECORDING_UNKNOWN:"沒有收到伺服器的結果：錄影開關可能已經改了一部分。下面是重新讀取的每間教室的實際狀態。",
  // Round 7 (2026-11-21): one room's change without an answer, and an activity record not written.
  SINGLE_UNKNOWN: "沒有收到伺服器的結果（連線中斷、逾時或伺服器錯誤）：這個變更可能已經完成，也可能沒有。下面是重新讀取的狀態，請確認後再決定是否重做。系統不會自己再送一次。",
  SINGLE_UNREAD: "沒有收到伺服器的結果，也還無法重新讀取教室的狀態：這個變更可能已經完成，也可能沒有。請確認網路後重新整理頁面，看過狀態再決定是否重做。",
  CREATE_UNKNOWN: "沒有收到伺服器的結果。目前的清單裡沒有這間新教室：伺服器沒有建立，或還在處理。請稍等一下再看清單，確認沒有之後再建立一次。",
  REPLACE_UNKNOWN: "沒有收到伺服器的結果。目前看來連結沒有更換（或伺服器還在處理）：請稍等一下再看一次；如果拿舊連結的人進不來，請再按一次「更換連結」。",
  REPLACED_UNSEEN: "連結已經更換，但新的連結沒有送到這個頁面；舊連結已經不能用。請再按一次「更換連結」，取得新的連結。",
  ACTIVITY_NOT_RECORDED: "變更已經完成，但這次操作沒有寫進操作紀錄。請通知 iHear 的技術人員：操作紀錄暫時無法寫入。",
  // Gate B (round 10): the room's list of students.
  INVALID_CODE: "學生代碼請用 1–20 個英文字母、數字或 -（不能用教室自動產生的代碼）。",
  INVALID_NAME: "請用英文字母輸入學生的名字（可以有空格、. 和 '）。",
  MEMBER_EXISTS: "這位學生已經在這間教室的名單上。",
  ROSTER_FULL: "一間教室的名單最多 100 位學生。",
  NO_SUCH_MEMBER: "名單上沒有這位學生，畫面已重新整理。",
  NOT_ON_ROSTER: "這位學生已經不在名單上，不能用他的個人連結進入。",
  ALREADY_BOUND: "這個申請是用另一位學生的個人連結送出的。",
  ALREADY_IN_LESSON: "這位學生這次上課已經有位子（已經在教室裡，或這次上課被請出過）。",
  ALREADY_IN_ANOTHER_ROOM: "這位學生現在在另一間教室上課，同一個學生一次只能在一間教室。",
  BINDING_CHANGED: "讓他進入的同時，這位學生的個人連結被更換或被移出名單：沒有讓他進入。請重新確認。",
  BINDING_CHANGED_NOT_UNDONE: "名單在讓他進入的同時改變了，系統沒能把他請出：請在「已讓進入」按「請出教室」。",
  ALREADY_IN_ANOTHER_ROOM_NOT_UNDONE: "同一個學生同時被讓進兩間教室，系統沒能把這一間的請出：請在「已讓進入」按「請出教室」。",
  CODE_NAME_MISMATCH: "這個代碼已經在另一間教室的名單上，名字或大小寫不同：同一個代碼就是同一位學生，請用一樣的代碼和名字。",
  ROSTER_CHANGED: "名單剛剛被別人改過了，畫面已重新整理，請再看一次。",
};
const CONSENT: Record<string, string> = {
  CONSENTED: "錄影同意有效", CONSENT_MISSING: "沒有錄影同意", CONSENT_WITHDRAWN: "錄影同意已撤回", CONSENT_EXPIRED: "錄影同意已過期", CONSENT_VERSION_MISMATCH: "錄影同意版本不符",
};
// A room's name as the server keeps it (lib/classroom-fixed-rooms.ts), to find a room just made.
const labelKey = (value: unknown) => String(value ?? "").normalize("NFC").trim().replace(/\s+/g, " ");
// What one room's change without an answer turns out to be, from the rooms read again (null: they
// could not be read). A room or link the server made but never sent is said, with what to do.
function unknownOutcome(action: string, input: Record<string, unknown>, before: Room[] | null, now: Room[] | null): string {
  if (!now) return ERRORS.SINGLE_UNREAD;
  if (action === "create" && before) {
    const known = new Set(before.map((room) => room.id));
    const made = now.find((room) => !known.has(room.id) && labelKey(room.label) === labelKey(input.label));
    return made ? `教室「${made.label}」已經建立，但它的連結沒有送到這個頁面（沒有人看過這個連結）。請在這間教室按「更換連結」，取得新的連結；小老師連結也請按「更換小老師連結」。` : ERRORS.CREATE_UNKNOWN;
  }
  if (action === "replace_link") {
    const was = before?.find((room) => room.id === input.room)?.linkGeneration;
    const is = now.find((room) => room.id === input.room)?.linkGeneration;
    return was != null && is != null && is > was ? ERRORS.REPLACED_UNSEEN : ERRORS.REPLACE_UNKNOWN;
  }
  // 2026-11-29: the tutor link, as the room's link.
  if (action === "replace_tutor_link") {
    const was = before?.find((room) => room.id === input.room)?.tutorLinkGeneration ?? 0;
    const is = now.find((room) => room.id === input.room)?.tutorLinkGeneration ?? 0;
    return is > was
      ? "小老師連結已經更換，但新的連結沒有送到這個頁面；舊的小老師連結已經不能用。請再按一次「更換小老師連結」，取得新的連結。"
      : "沒有收到伺服器的結果。目前看來小老師連結沒有更換（或伺服器還在處理）：請稍等一下再看一次。";
  }
  // 2026-12-03: a room deleted is no longer read back.
  if (action === "delete") {
    const label = before?.find((room) => room.id === input.room)?.label ?? "";
    return now.some((room) => room.id === input.room) ? ERRORS.SINGLE_UNKNOWN : `教室「${label}」已經刪除。`;
  }
  if (action === "add_member") {
    const listed = now.find((room) => room.id === input.room)?.members?.some((member) => member.code === String(input.code ?? "").trim());
    return listed ? `「${String(input.code ?? "").trim()}」已經加入名單，但個人連結沒有送到這個頁面（沒有人看過這個連結）。請按這位學生的「重發個人連結」，取得新的連結。` : ERRORS.SINGLE_UNKNOWN;
  }
  if (action === "reissue_pass") {
    const issued = (rooms: Room[] | null) => rooms?.find((room) => room.id === input.room)?.members?.find((member) => member.code === input.code)?.passIssuedAt ?? null;
    const was = issued(before), is = issued(now);
    return was && is && is !== was
      ? "個人連結已經更換，但新的連結沒有送到這個頁面；舊的個人連結已經不能用。請再按一次「重發個人連結」。"
      : "沒有收到伺服器的結果。名單上這位學生的個人連結發出時間沒有變（或伺服器還在處理）：請稍等再看一次；時間變了，就再按一次「重發個人連結」。";
  }
  return ERRORS.SINGLE_UNKNOWN;
}
const PRESENCE: Record<string, string> = { in: "在教室裡（Zoom 回報）", out: "已離開（Zoom 回報）" };
// Round 18c (point 17): Zoom's answer for one room, asked on the owner's press.
type Live = { state: "asking" | "failed" | "no-lesson" | "unavailable" | "answered"; at?: string; people?: Record<string, boolean>; others?: number };
const timeOf = (at?: string) => (at ? new Date(at).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "");
function liveNote(answer: Live | undefined) {
  if (!answer) return "按下後向 Zoom 查詢一次，不會改變教室。";
  if (answer.state === "asking") return "查詢中…";
  if (answer.state === "failed") return "這次沒有查到（Zoom 沒有回應），請再按一次。";
  if (answer.state === "no-lesson") return `現在沒有在上課（${timeOf(answer.at)}）。`;
  if (answer.state === "unavailable") return "這個網站的教室沒有連到 Zoom，無法查詢。";
  const count = Object.values(answer.people ?? {}).filter(Boolean).length;
  return `Zoom 說現在有 ${count} 位在教室裡${answer.others ? `，另有 ${answer.others} 位不在名單上` : ""}（${timeOf(answer.at)}）。`;
}
const time = (value: string) => new Date(value).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" });
const problemOf = (data: { code?: string; error?: string; labels?: unknown }) => {
  const names = Array.isArray(data?.labels) ? data.labels.filter((label): label is string => typeof label === "string") : [];
  return `${ERRORS[data?.code ?? ""] ?? data?.error ?? "操作失敗。"}${names.length ? `（${names.slice(0, 10).join("、")}${names.length > 10 ? ` 等 ${names.length} 個` : ""}）` : ""}`;
};
const named = (labels: string[]) => labels.join("、");
// The rooms made by create_many, as links received (a new room's link is its first version).
const roomsMade = (data: Record<string, unknown>): MadeLink[] => (Array.isArray(data.rooms) ? (data.rooms as Record<string, unknown>[]) : [])
  .filter((room) => room && typeof room.id === "string" && typeof room.label === "string" && typeof room.link === "string")
  .map((room) => ({ room: String(room.id), label: String(room.label), link: String(room.link), generation: 1 }));

export default function FixedRoomsPage() {
  const { principal } = useAdmin();
  const owner = principal.role === "owner";
  // 2026-12-03: this page, too, keeps the recordings going to Drive while it is open (in front or not).
  const filing = useFilingTicker({ every: owner ? TICK_EVERY_MS : null });
  const [rooms, setRooms] = useState<Room[] | null>(null);
  const [off, setOff] = useState(false);
  const [label, setLabel] = useState("");
  // Round 18: rooms made here let people in directly unless the owner unticks it.
  const [direct, setDirect] = useState(true);
  const entryAsked = direct ? "direct" : "approval";
  const [shown, setShown] = useState<Shown>(null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [prefix, setPrefix] = useState("Room");
  const [from, setFrom] = useState("1");
  const [to, setTo] = useState("10");
  const [list, setList] = useState<LinkList>(null);
  const [note, setNote] = useState("");
  const [onlyOccupied, setOnlyOccupied] = useState(false);
  const [search, setSearch] = useState("");
  // Gate B (round 10): which student on the list each waiting request is said to be (by request), and
  // the student to add to a room's list (by room).
  const [bindings, setBindings] = useState<Record<string, string>>({});
  // The student chosen for a waiting person, only while the choice is shown and that student is still
  // on the list (the switch turned off, or the student taken off the list, clears it).
  const bindChoice = (room: Room, person: Person) => {
    const chosen = bindings[person.request];
    return chosen && room.recording?.available && !person.student && (room.members ?? []).some((member) => member.code === chosen) ? chosen : null;
  };
  const [newMember, setNewMember] = useState<Record<string, { code: string; name: string }>>({});
  // Round 18c (the user's point 17): who is in each room now, by Zoom's word when the owner asks (by room).
  const [live, setLive] = useState<Record<string, Live>>({});
  async function askLive(roomId: string) {
    setLive((now) => ({ ...now, [roomId]: { state: "asking" } }));
    try {
      const response = await fetch(`/api/admin/classrooms/rooms?live=${encodeURIComponent(roomId)}`, { cache: "no-store", signal: AbortSignal.timeout(READ_WITHIN_MS) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data?.ok) { setLive((now) => ({ ...now, [roomId]: { state: "failed" } })); return; }
      if (!data.lesson) { setLive((now) => ({ ...now, [roomId]: { state: "no-lesson", at: data.checkedAt } })); return; }
      if (!data.available) { setLive((now) => ({ ...now, [roomId]: { state: "unavailable" } })); return; }
      const people: Record<string, boolean> = {};
      for (const person of data.people ?? []) people[person.request] = person.in === true;
      setLive((now) => ({ ...now, [roomId]: { state: "answered", at: data.checkedAt, people, others: Number(data.others) || 0 } }));
    } catch {
      setLive((now) => ({ ...now, [roomId]: { state: "failed" } }));
    }
  }

  // The rooms as the server lists them now; null when they could not be read. The page's only read.
  const readRooms = useCallback(async (): Promise<Room[] | null> => {
    try {
      const response = await fetch("/api/admin/classrooms/rooms", { cache: "no-store", signal: AbortSignal.timeout(READ_WITHIN_MS) });
      if (response.status === 404) { setOff(true); return null; }
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !Array.isArray(data?.rooms)) return null;
      setRooms(data.rooms);
      return data.rooms as Room[];
    } catch {
      return null;
    }
  }, []);
  const load = useCallback(async () => { await readRooms(); }, [readRooms]);
  useEffect(() => {
    if (!owner) return;
    void load();
    const timer = setInterval(() => { void load(); }, 4000);
    return () => clearInterval(timer);
  }, [owner, load]);

  // A list that holds links not yet downloaded: leaving the page asks first (the links exist nowhere else).
  useEffect(() => {
    if (!list || list.downloaded || Object.keys(list.made).length === 0) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [list]);

  // One change to one room; true when the server answered that it was made. No answer (the connection
  // dropped, the time ran out) or a server error means it may or may not have been made: the rooms are
  // read again and the page says what it finds, never sending it again by itself (round 7). A refusal
  // (4xx) changed nothing.
  async function act(action: string, input: Record<string, unknown>, confirmText?: string): Promise<boolean> {
    if (confirmText && !window.confirm(confirmText)) return false;
    setBusy(true);
    setProblem("");
    const before = rooms;
    try {
      let response: Response | null = null;
      let data: Record<string, unknown> = {};
      try {
        response = await fetch("/api/admin/classrooms/rooms", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...input }), signal: AbortSignal.timeout(ANSWER_WITHIN_MS) });
        data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      } catch {
        response = null;
      }
      if (!response || response.status >= 500) {
        setProblem(unknownOutcome(action, input, before, await readRooms()));
        return false;
      }
      if (!response.ok) {
        setProblem(ERRORS[String(data.code ?? "")] ?? (typeof data.error === "string" ? data.error : "操作失敗。"));
        await load();
        return false;
      }
      if (typeof data.link === "string") {
        const room = (data.room as { label?: string } | undefined)?.label ?? before?.find((entry) => entry.id === input.room)?.label ?? String(input.room ?? "");
        // 2026-11-29: a new room gives its tutor link too, shown in the same box.
        setShown({ room, link: data.link, ...(typeof data.tutorLink === "string" ? { tutorLink: data.tutorLink } : {}), ...(input.room ? { roomId: String(input.room) } : {}) });
      } else if (typeof data.tutorLink === "string") {
        const room = before?.find((entry) => entry.id === input.room)?.label ?? String(input.room ?? "");
        setShown({ room, link: data.tutorLink, tutor: true, ...(input.room ? { roomId: String(input.room) } : {}) });
      }
      if (typeof data.passLink === "string") {
        const room = before?.find((entry) => entry.id === input.room)?.label ?? String(input.room ?? "");
        const member = data.member as Member | undefined;
        setShown({ room, link: data.passLink, student: member ? `${member.name}（代碼 ${member.code}）` : String(input.code ?? ""), ...(input.room ? { roomId: String(input.room) } : {}) });
      }
      if (data.activity === "not_recorded") setProblem(ERRORS.ACTIVITY_NOT_RECORDED);
      await load();
      return true;
    } finally {
      setBusy(false);
    }
  }

  // One bulk request. Throws when no answer came at all (the connection dropped or the time ran out).
  async function send(action: string, input: Record<string, unknown>): Promise<PartAnswer> {
    const response = await fetch("/api/admin/classrooms/rooms", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...input }), signal: AbortSignal.timeout(ANSWER_WITHIN_MS) });
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: response.ok, status: response.status, data };
  }

  // The list as it stands after a change: shown at once with what was received, before anything else
  // is asked of the server; then every room asked about is read again and said as it stands.
  async function settle(run: Run, problemNow: string) {
    setList({ ...run, states: linkStates({ ...run, current: null }), checked: false, downloaded: false });
    if (problemNow) setProblem(problemNow);
    await recheck(run);
  }
  async function recheck(run: Run, downloaded = false) {
    const now = await readRooms();
    if (!now) return null;
    const states = linkStates({ ...run, current: generationsOf(now) });
    setList({ ...run, states, checked: true, downloaded });
    return states;
  }

  // New links for the rooms named, in parts the server takes; part of an earlier list (prior) when
  // a person chose to fill in what it lacks.
  async function regenerate(labels: string[], prior: LinkList) {
    setBusy(true);
    setProblem("");
    setNote("");
    try {
      const now = await readRooms();
      if (!now) { setProblem(ERRORS.NOT_SENT); return; }
      const wanted = new Set(labels.map((entry) => entry.toLowerCase()));
      const targets = now.filter((room) => wanted.has(room.label.toLowerCase()));
      const result = await exportInParts(targets, (ids) => send("export_links", { rooms: ids }));
      await settle({
        kind: prior?.kind ?? "export",
        asked: prior?.asked ?? targets.map((room) => room.label),
        baseline: prior?.baseline ?? generationsOf(now),
        made: mergeMade(prior?.made ?? {}, result.made),
      }, result.problem ? (result.problem.kind === "unknown" ? ERRORS.OUTCOME_UNKNOWN : problemOf(result.problem.data)) : "");
    } finally {
      setBusy(false);
    }
  }

  // Rooms made in bulk: a run of numbers (the form), or the names an earlier list could not make.
  async function makeRooms(labels: string[], request: Record<string, unknown>, prior: LinkList) {
    setBusy(true);
    setProblem("");
    setNote("");
    try {
      const now = await readRooms();
      if (!now) { setProblem(ERRORS.NOT_SENT); return; }
      let answer: PartAnswer | null = null;
      try { answer = await send("create_many", request); } catch { answer = null; }
      const outcome = partOutcome(answer, "rooms");
      // Refused whole: nothing was made, and an earlier list stays as it was.
      if (outcome === "refused") { setProblem(problemOf(answer!.data)); return; }
      await settle({
        kind: "create",
        asked: prior?.asked ?? labels,
        baseline: prior?.baseline ?? generationsOf(now),
        made: mergeMade(prior?.made ?? {}, outcome === "answered" ? roomsMade(answer!.data) : []),
      }, outcome === "unknown" ? ERRORS.OUTCOME_UNKNOWN : "");
    } finally {
      setBusy(false);
    }
  }

  // A new list takes the place of the one shown: when that one holds links not downloaded, ask first.
  const mayReplaceList = () => !list || list.downloaded || Object.keys(list.made).length === 0
    || window.confirm("上一份連結清單還沒有下載。繼續之後，那份清單會被取代，裡面的連結就拿不到了。確定要繼續嗎？");

  async function makeMany() {
    const range = bulkRange(prefix, from, to);
    if (!range) { setProblem(ERRORS.INVALID_BULK); return; }
    if (!mayReplaceList()) return;
    await makeRooms(labelsOfRange(range), { ...range, entry: entryAsked }, null);
  }

  // Every room's link anew (the list was lost, or every link is to change).
  async function exportAll() {
    const all = rooms ?? [];
    if (!all.length || !mayReplaceList()) return;
    if (!window.confirm(`這會更換全部 ${all.length} 間教室的連結：已經發出去的舊連結都不能再用來進教室（已經在教室裡的人不受影響）。正在等待進入的人，要用新連結重新輸入名字。新連結只顯示這一次。確定要重新產生嗎？`)) return;
    await regenerate(all.map((room) => room.label), null);
  }

  // What a person may choose after a list is not complete. Each asks first and says which rooms.
  async function fillLinks(labels: string[], stillWorking: number) {
    if (!list || !labels.length) return;
    if (!window.confirm(`為這 ${labels.length} 間教室重新產生連結：${named(labels)}。${stillWorking ? `其中 ${stillWorking} 間現在的連結還能用，也會換掉。` : ""}這幾間現在的連結都會失效，新連結會加進這份清單。確定嗎？`)) return;
    await regenerate(labels, list);
  }
  async function makeMissing(labels: string[]) {
    if (!list || !labels.length) return;
    if (!window.confirm(`建立這 ${labels.length} 間教室：${named(labels)}？`)) return;
    await makeRooms(labels, { labels, entry: entryAsked }, list);
  }
  async function checkAgain() {
    if (!list) return;
    setBusy(true);
    try {
      if (!(await recheck(list, list.downloaded))) setProblem(ERRORS.CHECK_FAILED);
      else setProblem("");
    } finally {
      setBusy(false);
    }
  }

  async function recordAll(on: boolean) {
    if (!window.confirm(on ? "開啟全部教室的錄影開關？之後每間教室是否真的錄影，仍然要看錄影的其他條件。" : "關閉全部教室的錄影開關？可能正在錄影的教室不會被關閉，會另外列出。")) return;
    setBusy(true);
    setProblem("");
    setNote("");
    try {
      let answer: PartAnswer | null = null;
      try { answer = await send("set_recording_all", { on }); } catch { answer = null; }
      const outcome = partOutcome(answer, "changed");
      if (outcome === "refused") { setProblem(problemOf(answer!.data)); return; }
      if (outcome === "unknown") { setProblem(ERRORS.RECORDING_UNKNOWN); return; }
      const data = answer!.data;
      const changed = (data.changed as unknown[] | undefined)?.length ?? 0;
      const unchanged = (data.unchanged as unknown[] | undefined)?.length ?? 0;
      const refused = ((data.refused as { label: string }[] | undefined) ?? []).map((entry) => entry.label);
      setNote(`錄影開關已${on ? "開啟" : "關閉"} ${changed} 間；${unchanged} 間原本就是這個設定。${refused.length ? `沒有變更的教室（可能正在錄影，請先結束那間的上課）：${refused.join("、")}。` : ""}`);
    } finally {
      await load();
      setBusy(false);
    }
  }

  // The file: read the rooms again first, so a link replaced since (here or anywhere) is left out
  // rather than handed out. Only links that are the rooms' links now go in.
  async function download() {
    if (!list) return;
    const states = (await recheck(list, list.downloaded)) ?? list.states;
    const rows = rowsToExport(list.made, states);
    if (!rows.length) return;
    const url = URL.createObjectURL(new Blob([linksCsv(window.location.origin, rows)], { type: "text/csv;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `ihear-room-links-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    setList((current) => (current ? { ...current, states, downloaded: true } : current));
  }
  function dismiss() {
    if (list && !list.downloaded && Object.keys(list.made).length > 0 && !window.confirm("這份清單還沒有下載。關閉之後就拿不到這些連結，只能再重新產生。確定要關閉嗎？")) return;
    setList(null);
  }

  if (!owner) return <section className="admin-panel"><h1>固定教室</h1><p>需要擁有者權限。</p></section>;
  if (off) return <section className="admin-panel"><h1>固定教室</h1><p role="status" data-rooms-off>{ERRORS.NOT_FOUND}</p></section>;
  const visible = rooms ? roomsToShow(rooms, { onlyOccupied, search }) : [];
  const recordingAvailable = Boolean(rooms?.some((room) => room.recording?.available));
  const summary = list ? summaryOf(list.asked, list.states) : null;
  const ready = list ? rowsToExport(list.made, list.states) : [];
  const creating = list?.kind === "create";
  const needLinks = summary ? [...summary.lost, ...summary.replacedAgain] : [];
  // A link shown this once (round 18d: in the room's card when it was made there, else at the top).
  // 2026-11-29: a tutor link has a box of its own (data-room-tutor-link), so [data-room-link] still
  // holds exactly one link (the room's, or a student's own); one "noted" button closes both.
  const tutorText = (room: string) => `「${room}」的小老師連結（只顯示這一次，請只交給小老師：用它進來的人在 Zoom 是主持人或管理者，可以開 Zoom 白板、開始和停止錄影；外流時請按「更換小老師連結」）：`;
  const noted = <button type="button" onClick={() => setShown(null)}>我已經記下連結</button>;
  const tutorBox = (value: NonNullable<Shown>, link: string, last: boolean) => (
    <div role="status" data-room-tutor-link data-room-link-in={value.roomId ? "card" : "top"}>
      <p>{tutorText(value.room)}</p>
      <p><code>{`${window.location.origin}${link}`}</code></p>
      {last && noted}
    </div>
  );
  const linkBox = (value: NonNullable<Shown>) => value.tutor ? tutorBox(value, value.link, true) : (
    <>
      <div role="status" data-room-link data-room-link-in={value.roomId ? "card" : "top"}>
        {value.student
          ? <p data-pass-link>「{value.room}」裡 {value.student} 的個人連結（只顯示這一次，請只交給這位學生；遺失或給錯人時請按「重發個人連結」）：</p>
          : <p>「{value.room}」的學生連結（只顯示這一次，請直接交給這間教室的學生；遺失時請更換連結）：</p>}
        <p><code>{`${window.location.origin}${value.link}`}</code></p>
        {!value.tutorLink && noted}
      </div>
      {value.tutorLink && tutorBox(value, value.tutorLink, true)}
    </>
  );

  return (
    <section className="admin-panel" data-fixed-rooms>
      <h1>固定教室</h1>
      <p><a className="admin-button secondary" href="/admin/classrooms" data-overview-link>← 線上教室</a></p>
      <DriveCard />
      {filing.filingOpen > 0 && <p className="admin-alert warning" role="status" data-filing-open={filing.filingOpen}>還有 {filing.filingOpen} 堂課的錄影還沒存進 Google 雲端硬碟。請讓這一頁（或「線上教室」總覽）開著，網站才會繼續存（可以切到別的分頁或視窗，但先別關掉）。</p>}
      <p role="note">每間教室一個固定連結，每間最多 10 人。打開連結的人輸入英文名字：「直接進入」的教室按下就進教室；「老師讓他進入」的教室會在這裡等待，由您讓他進入。名字是自己填的，不是身分：請先用畫面、聲音或詢問認出本人。讓他進入後，Zoom 和教室裡會顯示這個名字；同名的人會自動加上「B」。</p>
      <form onSubmit={(event) => { event.preventDefault(); void act("create", { label, entry: entryAsked }).then((done) => { if (done) setLabel(""); }); }} aria-label="建立固定教室">
        <label className="admin-field" data-room-direct-choice><span><input type="checkbox" checked={direct} onChange={(event) => setDirect(event.target.checked)} /> 直接進入（填名字就進教室，不用等您讓他進入；這裡建立的教室都套用）</span></label>
        <label className="admin-field"><span>教室名稱（例如 Room 1）</span><input value={label} onChange={(event) => setLabel(event.target.value)} maxLength={40} /></label>
        <button type="submit" disabled={busy || !label.trim()}>建立教室</button>
      </form>
      <details data-rooms-bulk>
        <summary>一次建立多間</summary>
        <form onSubmit={(event) => { event.preventDefault(); void makeMany(); }} aria-label="一次建立多間">
          <p>名稱會是「開頭＋號碼」，例如開頭 Room、從 1 到 100，就是 Room1 到 Room100。一次最多 100 間。</p>
          <label className="admin-field"><span>名稱開頭</span><input value={prefix} onChange={(event) => setPrefix(event.target.value)} maxLength={36} /></label>
          <label className="admin-field"><span>從幾號</span><input value={from} onChange={(event) => setFrom(event.target.value)} inputMode="numeric" maxLength={4} /></label>
          <label className="admin-field"><span>到幾號</span><input value={to} onChange={(event) => setTo(event.target.value)} inputMode="numeric" maxLength={4} /></label>
          <button type="submit" disabled={busy || !bulkRange(prefix, from, to)}>一次建立多間</button>
        </form>
        <p>
          <button type="button" disabled={busy || !rooms?.length} onClick={() => void exportAll()}>重新產生全部連結並下載</button>
          <span>　連結只在建立或更換時出現一次，系統不保存。清單遺失時用這個按鈕：每間教室都會換成新連結，舊連結不能再用來進教室。</span>
        </p>
      </details>
      {problem && <p role="alert" className="admin-error">{problem}</p>}
      {note && <p role="status" data-rooms-note>{note}</p>}
      {shown && !shown.roomId && linkBox(shown)}
      {list && summary && (
        <div role="status" data-room-links-list data-complete={summary.complete ? "yes" : "no"}>
          <p data-links-title>
            {creating
              ? (summary.complete ? `已建立 ${list.asked.length} 間教室，全部完成。` : `已建立並拿到 ${summary.done.length} 間教室的連結；${list.asked.length - summary.done.length} 間沒有完成，請看下面。`)
              : (summary.complete ? `已重新產生 ${list.asked.length} 間教室的連結，全部完成。` : `已拿到 ${summary.done.length} 間教室的新連結；${list.asked.length - summary.done.length} 間沒有完成，請看下面。`)}
          </p>
          <p>連結清單只在這裡出現這一次：請下載後交給各間教室的人；關閉這個訊息或重新整理頁面之後，就要重新產生才拿得到。</p>
          {!list.checked && <p data-links-unchecked>還沒能向伺服器確認每間教室的狀態：清單裡是已經收到的連結。請按「重新確認狀態」。</p>}
          {summary.lost.length > 0 && <p data-links-lost>{creating ? `這幾間已經建立，但沒有收到連結：${named(summary.lost)}。` : `這幾間的連結已經更換，但新連結沒有收到，原本的連結已經不能用：${named(summary.lost)}。`}</p>}
          {summary.replacedAgain.length > 0 && <p data-links-replaced-again>這幾間的連結在這之後又被更換了，這份清單裡的連結已經不能用，不會放進檔案：{named(summary.replacedAgain)}。</p>}
          {summary.unchanged.length > 0 && <p data-links-unchanged>{creating ? `這幾間原本就有，沒有更動：${named(summary.unchanged)}。` : `這幾間的連結沒有更換，原本的連結仍然可以用：${named(summary.unchanged)}。`}</p>}
          {summary.notCreated.length > 0 && <p data-links-not-created>這幾間沒有建立：{named(summary.notCreated)}。</p>}
          {summary.unknown.length > 0 && <p data-links-unknown>這幾間的狀態還不知道（沒有收到結果，也還沒能確認）：{named(summary.unknown)}。請按「重新確認狀態」，不要直接再按一次。</p>}
          <button type="button" disabled={busy || ready.length === 0} onClick={() => void download()}>下載清單（CSV，{ready.length} 間）</button>
          {list.checked && needLinks.length > 0 && <button type="button" data-links-fill disabled={busy} onClick={() => void fillLinks(needLinks, 0)}>{creating ? `為沒有收到連結的 ${needLinks.length} 間產生連結` : `為連結已失效的 ${needLinks.length} 間重新產生連結`}</button>}
          {list.checked && !creating && summary.unchanged.length > 0 && <button type="button" data-links-fill-unchanged disabled={busy} onClick={() => void fillLinks(summary.unchanged, summary.unchanged.length)}>也為連結沒有更換的 {summary.unchanged.length} 間產生新連結</button>}
          {list.checked && summary.notCreated.length > 0 && <button type="button" data-links-make-missing disabled={busy} onClick={() => void makeMissing(summary.notCreated)}>建立沒有建立的 {summary.notCreated.length} 間</button>}
          {(!list.checked || summary.unknown.length > 0) && <button type="button" data-links-recheck disabled={busy} onClick={() => void checkAgain()}>重新確認狀態</button>}
          <button type="button" onClick={dismiss}>我已經下載這份清單</button>
        </div>
      )}
      {recordingAvailable && (
        <p data-rooms-recording-all>
          錄影開關（全部教室）：
          <button type="button" disabled={busy} onClick={() => void recordAll(true)}>全部開啟</button>
          <button type="button" disabled={busy} onClick={() => void recordAll(false)}>全部關閉</button>
        </p>
      )}
      {rooms !== null && rooms.length > 0 && (
        <p data-rooms-filter>
          <label><input type="checkbox" checked={onlyOccupied} onChange={(event) => setOnlyOccupied(event.target.checked)} /> 只顯示有人的教室（在教室裡或等待中）</label>
          <label className="admin-field"><span>找教室</span><input value={search} onChange={(event) => setSearch(event.target.value)} maxLength={40} placeholder="例如 Room12" /></label>
          <span data-rooms-count>顯示 {visible.length}／共 {rooms.length} 間</span>
        </p>
      )}
      {rooms === null ? <p>載入中…</p> : rooms.length === 0 ? <p>還沒有固定教室。</p> : visible.length === 0 ? <p data-rooms-none>沒有符合的教室。</p> : visible.map((room) => (
        <article key={room.id} className="admin-card" data-room={room.label} data-room-in-use={room.disabled ? "no" : "yes"}>
          <h2>{room.label}{room.disabled ? "（停用中）" : ""}</h2>
          {shown && shown.roomId === room.id && linkBox(shown)}
          <p>{room.lesson ? `上課中，最晚到 ${time(room.lesson.endsAt)}` : "目前沒有在上課"}・教室裡 {room.inRoom.length}/{room.capacity} 人・學生連結第 {room.linkGeneration} 版・<span data-tutor-link-version={room.tutorLinkGeneration ?? 0}>{room.tutorLinkGeneration ? `小老師連結第 ${room.tutorLinkGeneration} 版` : "還沒有小老師連結"}</span></p>
          <p data-room-settings-now={`${room.form ?? "group"}:${room.capacity}:${room.minutes ?? 120}:${room.entry ?? "approval"}`}>{room.entry === "direct" ? "直接進入" : "老師讓他進入"}・{room.form === "one_to_one" ? "一對一" : "小組"}・最多 {room.capacity} 人・每次上課 {room.minutes ?? 120} 分鐘（可延長，最長 180 分鐘）</p>
          {room.disabled && <p role="note" data-room-disabled>這間教室停用中：拿連結的人不能申請進入，也不能讓人進來。連結沒有改變，重新啟用後原本的連結可以再用。</p>}
          <p>
            <button type="button" disabled={busy} onClick={() => void act("replace_link", { room: room.id }, `更換「${room.label}」的學生連結？舊的學生連結立刻不能再用來進教室；小老師連結不受影響；已經在教室裡的人不受影響。新連結只顯示一次。`)}>更換連結</button>
            <button type="button" data-replace-tutor-link disabled={busy} onClick={() => void act("replace_tutor_link", { room: room.id }, room.tutorLinkGeneration ? `更換「${room.label}」的小老師連結？舊的小老師連結立刻不能再用；學生連結不受影響；已經在教室裡的人不受影響。新連結只顯示一次。` : `建立「${room.label}」的小老師連結？用它進來的人在 Zoom 是主持人或管理者。連結只顯示一次。`)}>{room.tutorLinkGeneration ? "更換小老師連結" : "建立小老師連結"}</button>
            {room.lesson && <button type="button" disabled={busy} onClick={() => void act("end_lesson", { room: room.id }, `結束「${room.label}」這次上課？所有人會離開，Session 會結束。`)}>結束這次上課</button>}
            {room.lesson && room.lesson.extendable !== false && <button type="button" data-room-extend disabled={busy} onClick={() => void act("extend_lesson", { room: room.id }, `「${room.label}」這次上課延長 30 分鐘？從開始算起最長 180 分鐘。`)}>延長 30 分鐘</button>}
            {room.lesson && room.lesson.extendable === false && <span data-room-extend-limit>已到最長 180 分鐘，不能再延長</span>}
            {room.disabled
              ? <button type="button" disabled={busy} onClick={() => void act("enable", { room: room.id }, `重新啟用「${room.label}」？原本的連結會再次可以申請進入。`)}>重新啟用</button>
              : <button type="button" disabled={busy} onClick={() => void act("disable", { room: room.id }, `停用「${room.label}」？停用後拿連結的人不能申請進入，正在等待的申請會結束，也不能讓人進來。連結不會改變，重新啟用後原本的連結可以再用。正在上課的教室不能停用：請先結束這次上課。`)}>停用這間教室</button>}
            {/* 2026-12-03 (the iHear teacher): delete a room. Refused on the server while a lesson is open
                or its last recording is not in Drive yet. */}
            <button type="button" data-room-delete disabled={busy || Boolean(room.lesson)} onClick={() => void act("delete", { room: room.id }, `刪除「${room.label}」？刪除後這間教室會從清單消失，學生連結和小老師連結都立刻不能再用，而且不能復原。已經存進 Google 雲端硬碟的錄影不會被刪除。這個名稱之後可以再用來建立新教室（會是新的連結）。`)}>刪除這間教室</button>
          </p>
          {/* The room's settings (the user, 2026-11-24): one-to-one or a group, how many it holds and how
              long a lesson lasts. The capacity counts for the next person let in; the length, from the
              room's next lesson. */}
          <details data-room-settings>
            <summary>教室設定</summary>
            <form key={`${room.id}:${room.form ?? "group"}:${room.capacity}:${room.minutes ?? 120}:${room.entry ?? "approval"}`} onSubmit={(event) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              void act("set_settings", { room: room.id, form: String(data.get("form") ?? ""), capacity: Number(data.get("capacity")), minutes: Number(data.get("minutes")), entry: String(data.get("entry") ?? "") });
            }}>
              <label className="admin-field"><span>形式</span>
                <select name="form" defaultValue={room.form ?? "group"}>
                  <option value="one_to_one">一對一</option>
                  <option value="group">小組</option>
                </select>
              </label>
              <label className="admin-field"><span>進入方式</span>
                <select name="entry" defaultValue={room.entry ?? "approval"}>
                  <option value="direct">直接進入（填名字就進教室）</option>
                  <option value="approval">老師讓他進入</option>
                </select>
              </label>
              <label className="admin-field"><span>人數上限（2–10）</span><input name="capacity" type="number" min={2} max={10} step={1} defaultValue={room.capacity} required /></label>
              <label className="admin-field"><span>每次上課（30–180 分鐘）</span><input name="minutes" type="number" min={30} max={180} step={1} defaultValue={room.minutes ?? 120} required /></label>
              <button type="submit" disabled={busy}>儲存設定</button>
              <p>人數上限從下一位讓他進入的人開始算，已經在教室裡的人不受影響；每次上課的長度從下一次上課開始。</p>
            </form>
          </details>
          {room.recording?.available && (
            <p data-room-recording={room.recording.on ? "on" : "off"}>
              錄影開關：{room.recording.on ? "開啟" : "關閉"}
              <button type="button" disabled={busy} onClick={() => void act("set_recording", { room: room.id, on: !room.recording!.on })}>{room.recording.on ? "關閉這間的錄影開關" : "開啟這間的錄影開關"}</button>
            </p>
          )}
          {room.recording?.notice && room.recording.on && room.recording.now && (
            <p data-room-recording-state={room.recording.now.state}>
              {room.recording.lastLesson ? "上一次上課的錄影：" : "這次上課的錄影："}{recordingWords(room.recording.now)}
            </p>
          )}
          {room.recording?.available && !room.recording.notice && room.lesson && (
            <div data-room-recording-now={room.recording.status ?? "unknown"}>
              <p>這次上課的錄影：{room.recording.label ?? "還不知道"}</p>
              {((room.recording.consentLacking?.inRoom ?? 0) > 0 || (room.recording.consentLacking?.takenOut ?? []).length > 0) && (
                <p role="note" data-room-consent-missing>這次上課有人沒有有效的錄影同意：教室裡 {room.recording.consentLacking?.inRoom ?? 0} 位{(room.recording.consentLacking?.takenOut ?? []).length ? `，已請出但仍算在這次上課裡的 ${room.recording.consentLacking!.takenOut.length} 位（代碼 ${room.recording.consentLacking!.takenOut.join("、")}）` : ""}。所以這次上課不會錄影；錄影中時，沒有同意的人不能進入。</p>
              )}
              {(room.recording.anomalies ?? []).length > 0 && <p role="alert" data-room-anomalies>需要處理的異常：{room.recording.anomalies!.map((entry) => entry.code).join("、")}（請到課堂異常頁面查看）。</p>}
            </div>
          )}
          {room.recording?.available && !room.recording.notice && (
            <details data-room-roster>
              <summary>學生名單（{room.members?.length ?? 0}）：錄影同意依學生代碼記錄</summary>
              <p role="note">名單上的每位學生有自己的代碼和個人連結。用個人連結申請的人，進入後在 Zoom 裡用他的學生代碼，錄影同意就是這個代碼的同意。用教室連結申請的人，您可以在讓他進入時指定他是名單上的哪一位。哪一種方式要正式使用、個人連結怎麼交給學生（或家長），要等 iHear 決定。</p>
              {(room.members ?? []).length === 0 ? <p>名單上還沒有學生。</p> : (
                <ul data-roster>
                  {(room.members ?? []).map((member) => (
                    <li key={member.code} data-roster-member={member.code}>
                      {member.name}（代碼 {member.code}）{member.passIssuedAt ? `・個人連結 ${time(member.passIssuedAt)} 發出` : ""}
                      <button type="button" disabled={busy} onClick={() => void act("reissue_pass", { room: room.id, code: member.code }, `重發 ${member.name}（${member.code}）的個人連結？舊的個人連結立刻不能再用來申請；用舊連結正在等待的申請會失效。已經在教室裡的人不受影響。新連結只顯示一次。`)}>重發個人連結</button>
                      <button type="button" disabled={busy} onClick={() => void act("remove_member", { room: room.id, code: member.code }, `把 ${member.name}（${member.code}）移出這間教室的名單？他的個人連結會失效。已經在教室裡的人不受影響；他的錄影同意紀錄不會改變。`)}>移出名單</button>
                    </li>
                  ))}
                </ul>
              )}
              <form aria-label="加入名單" onSubmit={(event) => { event.preventDefault(); const entry = newMember[room.id] ?? { code: "", name: "" }; void act("add_member", { room: room.id, code: entry.code, name: entry.name }).then((done) => { if (done) setNewMember((all) => ({ ...all, [room.id]: { code: "", name: "" } })); }); }}>
                <label className="admin-field"><span>學生代碼</span><input value={newMember[room.id]?.code ?? ""} onChange={(event) => setNewMember((all) => ({ ...all, [room.id]: { code: event.target.value, name: all[room.id]?.name ?? "" } }))} maxLength={20} /></label>
                <label className="admin-field"><span>英文名字</span><input value={newMember[room.id]?.name ?? ""} onChange={(event) => setNewMember((all) => ({ ...all, [room.id]: { code: all[room.id]?.code ?? "", name: event.target.value } }))} maxLength={40} /></label>
                <button type="submit" disabled={busy || !(newMember[room.id]?.code ?? "").trim() || !(newMember[room.id]?.name ?? "").trim()}>加入名單並產生個人連結</button>
              </form>
            </details>
          )}
          <h3>等待中</h3>
          {room.waiting.length === 0 ? <p>沒有人在等待。</p> : (
            <ul data-waiting>
              {room.waiting.map((person) => (
                <li key={person.request} data-waiting-person={person.name}>
                  {person.name}（{time(person.at)}）{person.student ? `・個人連結：代碼 ${person.student}` : ""}
                  {room.recording?.available && !room.recording.notice && !person.student && (room.members ?? []).length > 0 && (
                    <label data-bind-to>　是名單上的：
                      <select value={bindChoice(room, person) ?? ""} onChange={(event) => setBindings((all) => ({ ...all, [person.request]: event.target.value }))}>
                        <option value="">不指定（用教室產生的代碼，不能錄影）</option>
                        {(room.members ?? []).map((member) => <option key={member.code} value={member.code}>{member.name}（{member.code}）</option>)}
                      </select>
                    </label>
                  )}
                  <button type="button" disabled={busy} onClick={() => { const chosen = bindChoice(room, person); void act("admit", { room: room.id, request: person.request, ...(chosen ? { bindTo: chosen } : {}) }, chosen ? `讓「${person.name}」以名單上的 ${chosen} 進入？請先確認他就是這位學生：錄影同意依這個代碼判斷。` : undefined); }}>讓他進入</button>
                  <button type="button" disabled={busy} onClick={() => void act("decline", { room: room.id, request: person.request }, `不讓「${person.name}」進入？`)}>不讓他進入</button>
                </li>
              ))}
            </ul>
          )}
          <h3>已讓進入</h3>
          <p data-room-live={live[room.id]?.state ?? "not-asked"}>
            <button type="button" disabled={live[room.id]?.state === "asking"} onClick={() => void askLive(room.id)}>問 Zoom：現在誰在教室裡</button>
            {" "}{liveNote(live[room.id])}
          </p>
          {room.inRoom.length === 0 ? <p>還沒有人。</p> : (
            <ul data-in-room>
              {room.inRoom.map((person) => (
                <li key={person.request} data-in-room-person={person.name}>
                  {person.name}（代碼 {person.code}{person.student ? (person.boundBy === "pass" ? "・個人連結" : "・您指定的名單學生") : ""}）・{person.presence ? PRESENCE[person.presence] : "是否在線：Zoom 還沒有回報"}
                  {live[room.id]?.state === "answered" && person.request in (live[room.id]?.people ?? {}) && (
                    <span data-live-in={live[room.id]!.people![person.request] ? "in" : "out"}>・{live[room.id]!.people![person.request] ? "現在在教室裡" : "現在不在教室裡"}（Zoom，{timeOf(live[room.id]!.at)}）</span>
                  )}
                  {person.consent && <span data-consent={person.consent}>・{CONSENT[person.consent] ?? person.consent}</span>}
                  <button type="button" disabled={busy} onClick={() => void act("remove", { room: room.id, request: person.request }, `請「${person.name}」離開這間教室？教室會換到新的 Zoom Session，其他人會自動重新連線。${room.entry === "direct" ? "這間教室是「直接進入」：他可以用同一個連結再進來。要擋住他，請接著按「更換連結」，再把新連結發給教室裡的其他人。" : "他手上的連結不能再進來。"}`)}>請出教室</button>
                </li>
              ))}
            </ul>
          )}
        </article>
      ))}
    </section>
  );
}
