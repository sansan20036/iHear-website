"use client";

import { useCallback, useEffect, useState } from "react";
import { useAdmin } from "../../admin-context";
import { TICK_EVERY_MS, useFilingTicker } from "../filing-ticker";
import { DriveCard } from "./drive-card";
import { LOCALE_TAG } from "./drive-words";
import { ROOMS_COPY, type ListKind, type RoomsCopy } from "./rooms-copy";
import {
  bulkRange, exportInParts, generationsOf, labelsOfRange, linksCsv, linkStates, mergeMade, partOutcome, roomsToShow, rowsToExport, summaryOf,
  tutorGenerationsOf, withoutTutorLink,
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
function recordingWords(t: RoomsCopy, now: { state: string; files: number; stored: number }) {
  const words = t.recordingNow;
  if (now.state === "RECORDING") return words.recording;
  if (now.state === "PROCESSING") return now.files ? words.processing(now.files, now.stored) : words.processingWait;
  if (now.state === "STORED") return words.stored(now.stored);
  if (now.state === "FAILED") return words.failed;
  return words.none;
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
// kind (2026-12-04): rooms made ("create": each room's link and tutor link), every room's link anew
// ("export"), or every room's tutor link anew ("tutors": link, generation and states are then the tutor
// links'). tutorNow: each room's tutor link version as last read (null before), for a list of rooms
// just made, whose tutor links are listed only while they still work.
type Run = { kind: ListKind; asked: string[]; baseline: Record<string, number>; made: Record<string, MadeLink> };
type LinkList = (Run & { states: Record<string, RoomLinkState>; checked: boolean; downloaded: boolean; tutorNow: Record<string, number> | null }) | null;
// The versions a list's links are compared with: the tutor links' for a list of tutor links.
const generationsFor = (kind: ListKind, rooms: readonly Room[]) => (kind === "tutors" ? tutorGenerationsOf(rooms) : generationsOf(rooms));

// How long an answer is waited for before the outcome is taken as not known.
const ANSWER_WITHIN_MS = 90_000;
const READ_WITHIN_MS = 30_000;

// The page's words, in the admin's language: rooms-copy.ts (2026-12-03).
// A room's name as the server keeps it (lib/classroom-fixed-rooms.ts), to find a room just made.
const labelKey = (value: unknown) => String(value ?? "").normalize("NFC").trim().replace(/\s+/g, " ");
// What one room's change without an answer turns out to be, from the rooms read again (null: they
// could not be read). A room or link the server made but never sent is said, with what to do.
function unknownOutcome(t: RoomsCopy, action: string, input: Record<string, unknown>, before: Room[] | null, now: Room[] | null): string {
  if (!now) return t.errors.SINGLE_UNREAD;
  if (action === "create" && before) {
    const known = new Set(before.map((room) => room.id));
    const made = now.find((room) => !known.has(room.id) && labelKey(room.label) === labelKey(input.label));
    return made ? t.unknown.created(made.label) : t.errors.CREATE_UNKNOWN;
  }
  if (action === "replace_link") {
    const was = before?.find((room) => room.id === input.room)?.linkGeneration;
    const is = now.find((room) => room.id === input.room)?.linkGeneration;
    return was != null && is != null && is > was ? t.errors.REPLACED_UNSEEN : t.errors.REPLACE_UNKNOWN;
  }
  // 2026-11-29: the tutor link, as the room's link.
  if (action === "replace_tutor_link") {
    const was = before?.find((room) => room.id === input.room)?.tutorLinkGeneration ?? 0;
    const is = now.find((room) => room.id === input.room)?.tutorLinkGeneration ?? 0;
    return is > was ? t.unknown.tutorReplacedUnseen : t.unknown.tutorReplaceUnknown;
  }
  // 2026-12-03: a room deleted is no longer read back.
  if (action === "delete") {
    const label = before?.find((room) => room.id === input.room)?.label ?? "";
    return now.some((room) => room.id === input.room) ? t.errors.SINGLE_UNKNOWN : t.unknown.deleted(label);
  }
  if (action === "add_member") {
    const listed = now.find((room) => room.id === input.room)?.members?.some((member) => member.code === String(input.code ?? "").trim());
    return listed ? t.unknown.memberAdded(String(input.code ?? "").trim()) : t.errors.SINGLE_UNKNOWN;
  }
  if (action === "reissue_pass") {
    const issued = (rooms: Room[] | null) => rooms?.find((room) => room.id === input.room)?.members?.find((member) => member.code === input.code)?.passIssuedAt ?? null;
    const was = issued(before), is = issued(now);
    return was && is && is !== was ? t.unknown.passReplacedUnseen : t.unknown.passUnknown;
  }
  return t.errors.SINGLE_UNKNOWN;
}
// Round 18c (point 17): Zoom's answer for one room, asked on the owner's press.
type Live = { state: "asking" | "failed" | "no-lesson" | "unavailable" | "answered"; at?: string; people?: Record<string, boolean>; others?: number };
// The rooms made by create_many, as links received (a new room's link is its first version), each with
// its tutor link when the answer gives it (2026-12-04; also its first version).
const roomsMade = (data: Record<string, unknown>): MadeLink[] => (Array.isArray(data.rooms) ? (data.rooms as Record<string, unknown>[]) : [])
  .filter((room) => room && typeof room.id === "string" && typeof room.label === "string" && typeof room.link === "string")
  .map((room) => ({ room: String(room.id), label: String(room.label), link: String(room.link), generation: 1, ...(typeof room.tutorLink === "string" ? { tutorLink: room.tutorLink } : {}) }));

export default function FixedRoomsPage() {
  const { principal, locale } = useAdmin();
  // 2026-12-03 (the user: 「選英文(EN)，還是顯示中文」): the page speaks the admin's language.
  const t = ROOMS_COPY[locale];
  const tag = LOCALE_TAG[locale];
  const timeOf = (at?: string) => (at ? new Date(at).toLocaleTimeString(tag, { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "");
  const time = (value: string) => new Date(value).toLocaleTimeString(tag, { hour: "2-digit", minute: "2-digit" });
  const named = (labels: string[]) => labels.join(t.join);
  const problemOf = (data: { code?: string; error?: string; labels?: unknown }) => {
    const names = Array.isArray(data?.labels) ? data.labels.filter((label): label is string => typeof label === "string") : [];
    return `${t.errors[data?.code ?? ""] ?? data?.error ?? t.failed}${t.labels(names)}`;
  };
  // Round 18c (point 17): Zoom's answer for one room, asked on the owner's press.
  const liveNote = (answer: Live | undefined) => {
    if (!answer) return t.live.idle;
    if (answer.state === "asking") return t.live.asking;
    if (answer.state === "failed") return t.live.failed;
    if (answer.state === "no-lesson") return t.live.noLesson(timeOf(answer.at));
    if (answer.state === "unavailable") return t.live.unavailable;
    const count = Object.values(answer.people ?? {}).filter(Boolean).length;
    return t.live.answered(count, answer.others ?? 0, timeOf(answer.at));
  };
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
        setProblem(unknownOutcome(t, action, input, before, await readRooms()));
        return false;
      }
      if (!response.ok) {
        setProblem(t.errors[String(data.code ?? "")] ?? (typeof data.error === "string" ? data.error : t.failed));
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
        setShown({ room, link: data.passLink, student: member ? t.student(member.name, member.code) : String(input.code ?? ""), ...(input.room ? { roomId: String(input.room) } : {}) });
      }
      if (data.activity === "not_recorded") setProblem(t.errors.ACTIVITY_NOT_RECORDED);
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
    setList({ ...run, states: linkStates({ ...run, current: null }), checked: false, downloaded: false, tutorNow: null });
    if (problemNow) setProblem(problemNow);
    await recheck(run);
  }
  async function recheck(run: Run, downloaded = false) {
    const now = await readRooms();
    if (!now) return null;
    const states = linkStates({ ...run, current: generationsFor(run.kind, now) });
    const tutorNow = tutorGenerationsOf(now);
    setList({ ...run, states, checked: true, downloaded, tutorNow });
    return { states, tutorNow };
  }

  // New links for the rooms named, in parts the server takes; part of an earlier list (prior) when
  // a person chose to fill in what it lacks. tutors (2026-12-04): the rooms' tutor links, for a new
  // list; an earlier list keeps its own kind.
  async function regenerate(labels: string[], prior: LinkList, tutors = false) {
    setBusy(true);
    setProblem("");
    setNote("");
    try {
      const now = await readRooms();
      if (!now) { setProblem(t.errors.NOT_SENT); return; }
      const wanted = new Set(labels.map((entry) => entry.toLowerCase()));
      const targets = now.filter((room) => wanted.has(room.label.toLowerCase()));
      const kind: ListKind = prior?.kind ?? (tutors ? "tutors" : "export");
      const result = await exportInParts(targets, (ids) => send(kind === "tutors" ? "export_tutor_links" : "export_links", { rooms: ids }));
      await settle({
        kind,
        asked: prior?.asked ?? targets.map((room) => room.label),
        baseline: prior?.baseline ?? generationsFor(kind, now),
        made: mergeMade(prior?.made ?? {}, result.made),
      }, result.problem ? (result.problem.kind === "unknown" ? t.errors.OUTCOME_UNKNOWN : problemOf(result.problem.data)) : "");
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
      if (!now) { setProblem(t.errors.NOT_SENT); return; }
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
      }, outcome === "unknown" ? t.errors.OUTCOME_UNKNOWN : "");
    } finally {
      setBusy(false);
    }
  }

  // A new list takes the place of the one shown: when that one holds links not downloaded, ask first.
  const mayReplaceList = () => !list || list.downloaded || Object.keys(list.made).length === 0
    || window.confirm(t.replaceListConfirm);

  async function makeMany() {
    const range = bulkRange(prefix, from, to);
    if (!range) { setProblem(t.errors.INVALID_BULK); return; }
    if (!mayReplaceList()) return;
    await makeRooms(labelsOfRange(range), { ...range, entry: entryAsked }, null);
  }

  // Every room's link anew (the list was lost, or every link is to change).
  async function exportAll() {
    const all = rooms ?? [];
    if (!all.length || !mayReplaceList()) return;
    if (!window.confirm(t.exportAllConfirm(all.length))) return;
    await regenerate(all.map((room) => room.label), null);
  }
  // Every room's tutor link anew (2026-12-04): a list of tutor links for the teacher's class notices;
  // the rooms' own links are not touched.
  async function exportTutors() {
    const all = rooms ?? [];
    if (!all.length || !mayReplaceList()) return;
    if (!window.confirm(t.exportTutorsConfirm(all.length))) return;
    await regenerate(all.map((room) => room.label), null, true);
  }

  // What a person may choose after a list is not complete. Each asks first and says which rooms.
  async function fillLinks(labels: string[], stillWorking: number) {
    if (!list || !labels.length) return;
    if (!window.confirm(t.fillConfirm(list.kind, labels.length, named(labels), stillWorking))) return;
    await regenerate(labels, list);
  }
  async function makeMissing(labels: string[]) {
    if (!list || !labels.length) return;
    if (!window.confirm(t.makeMissingConfirm(labels.length, named(labels)))) return;
    await makeRooms(labels, { labels, entry: entryAsked }, list);
  }
  async function checkAgain() {
    if (!list) return;
    setBusy(true);
    try {
      if (!(await recheck(list, list.downloaded))) setProblem(t.errors.CHECK_FAILED);
      else setProblem("");
    } finally {
      setBusy(false);
    }
  }

  async function recordAll(on: boolean) {
    if (!window.confirm(t.recordAllConfirm(on))) return;
    setBusy(true);
    setProblem("");
    setNote("");
    try {
      let answer: PartAnswer | null = null;
      try { answer = await send("set_recording_all", { on }); } catch { answer = null; }
      const outcome = partOutcome(answer, "changed");
      if (outcome === "refused") { setProblem(problemOf(answer!.data)); return; }
      if (outcome === "unknown") { setProblem(t.errors.RECORDING_UNKNOWN); return; }
      const data = answer!.data;
      const changed = (data.changed as unknown[] | undefined)?.length ?? 0;
      const unchanged = (data.unchanged as unknown[] | undefined)?.length ?? 0;
      const refused = ((data.refused as { label: string }[] | undefined) ?? []).map((entry) => entry.label);
      setNote(t.recordAllNote(on, changed, unchanged, refused.length ? named(refused) : ""));
    } finally {
      await load();
      setBusy(false);
    }
  }

  // The file: read the rooms again first, so a link replaced since (here or anywhere) is left out
  // rather than handed out. Only links that are the rooms' links now go in.
  // 2026-12-04: a list of rooms just made has both links (a column each); a list of tutor links has
  // its own heading and file name, so it is never taken for the students' list.
  async function download() {
    if (!list) return;
    const read = await recheck(list, list.downloaded);
    const states = read?.states ?? list.states;
    const tutorNow = read ? read.tutorNow : list.tutorNow;
    const rows = rowsToExport(list.made, states, list.kind === "create" ? tutorNow : undefined);
    if (!rows.length) return;
    const columns = list.kind === "create" ? "both" : list.kind === "tutors" ? "tutor" : "student";
    const url = URL.createObjectURL(new Blob([linksCsv(window.location.origin, rows, columns)], { type: "text/csv;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `ihear-room-${list.kind === "tutors" ? "tutor-links" : "links"}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    setList((current) => (current ? { ...current, states, tutorNow, downloaded: true } : current));
  }
  function dismiss() {
    if (list && !list.downloaded && Object.keys(list.made).length > 0 && !window.confirm(t.dismissConfirm)) return;
    setList(null);
  }

  if (!owner) return <section className="admin-panel"><h1>{t.title}</h1><p>{t.ownerOnly}</p></section>;
  if (off) return <section className="admin-panel"><h1>{t.title}</h1><p role="status" data-rooms-off>{t.errors.NOT_FOUND}</p></section>;
  const visible = rooms ? roomsToShow(rooms, { onlyOccupied, search }) : [];
  const recordingAvailable = Boolean(rooms?.some((room) => room.recording?.available));
  const summary = list ? summaryOf(list.asked, list.states) : null;
  const creating = list?.kind === "create";
  const ready = list ? rowsToExport(list.made, list.states, creating ? list.tutorNow : undefined) : [];
  // Rooms just made that go in the file without a tutor link (2026-12-04).
  const noTutor = list && creating ? withoutTutorLink(list.made, list.states, list.tutorNow) : [];
  const needLinks = summary ? [...summary.lost, ...summary.replacedAgain] : [];
  // A link shown this once (round 18d: in the room's card when it was made there, else at the top).
  // 2026-11-29: a tutor link has a box of its own (data-room-tutor-link), so [data-room-link] still
  // holds exactly one link (the room's, or a student's own); one "noted" button closes both.
  const noted = <button type="button" onClick={() => setShown(null)}>{t.noted}</button>;
  const tutorBox = (value: NonNullable<Shown>, link: string, last: boolean) => (
    <div role="status" data-room-tutor-link data-room-link-in={value.roomId ? "card" : "top"}>
      <p>{t.tutorText(value.room)}</p>
      <p><code>{`${window.location.origin}${link}`}</code></p>
      {last && noted}
    </div>
  );
  const linkBox = (value: NonNullable<Shown>) => value.tutor ? tutorBox(value, value.link, true) : (
    <>
      <div role="status" data-room-link data-room-link-in={value.roomId ? "card" : "top"}>
        {value.student
          ? <p data-pass-link>{t.passLinkText(value.room, value.student)}</p>
          : <p>{t.roomLinkText(value.room)}</p>}
        <p><code>{`${window.location.origin}${value.link}`}</code></p>
        {!value.tutorLink && noted}
      </div>
      {value.tutorLink && tutorBox(value, value.tutorLink, true)}
    </>
  );

  return (
    <section className="admin-panel" data-fixed-rooms>
      <h1>{t.title}</h1>
      <p><a className="admin-button secondary" href="/admin/classrooms" data-overview-link>{t.back}</a></p>
      <DriveCard />
      {filing.filingOpen > 0 && <p className="admin-alert warning" role="status" data-filing-open={filing.filingOpen}>{t.filingOpen(filing.filingOpen)}</p>}
      <p role="note">{t.intro}</p>
      <form onSubmit={(event) => { event.preventDefault(); void act("create", { label, entry: entryAsked }).then((done) => { if (done) setLabel(""); }); }} aria-label={t.createForm}>
        <label className="admin-field" data-room-direct-choice><span><input type="checkbox" checked={direct} onChange={(event) => setDirect(event.target.checked)} /> {t.direct}</span></label>
        <label className="admin-field"><span>{t.labelName}</span><input value={label} onChange={(event) => setLabel(event.target.value)} maxLength={40} /></label>
        <button type="submit" disabled={busy || !label.trim()}>{t.create}</button>
      </form>
      <details data-rooms-bulk>
        <summary>{t.bulkSummary}</summary>
        <form onSubmit={(event) => { event.preventDefault(); void makeMany(); }} aria-label={t.bulk}>
          <p>{t.bulkHelp}</p>
          <label className="admin-field"><span>{t.prefix}</span><input value={prefix} onChange={(event) => setPrefix(event.target.value)} maxLength={36} /></label>
          <label className="admin-field"><span>{t.from}</span><input value={from} onChange={(event) => setFrom(event.target.value)} inputMode="numeric" maxLength={4} /></label>
          <label className="admin-field"><span>{t.to}</span><input value={to} onChange={(event) => setTo(event.target.value)} inputMode="numeric" maxLength={4} /></label>
          <button type="submit" disabled={busy || !bulkRange(prefix, from, to)}>{t.bulk}</button>
        </form>
        <p>
          <button type="button" disabled={busy || !rooms?.length} onClick={() => void exportAll()}>{t.exportAll}</button>
          <span>{t.exportAllHelp}</span>
        </p>
        <p>
          <button type="button" data-export-tutor-links disabled={busy || !rooms?.length} onClick={() => void exportTutors()}>{t.exportTutors}</button>
          <span>{t.exportTutorsHelp}</span>
        </p>
      </details>
      {problem && <p role="alert" className="admin-error">{problem}</p>}
      {note && <p role="status" data-rooms-note>{note}</p>}
      {shown && !shown.roomId && linkBox(shown)}
      {list && summary && (
        <div role="status" data-room-links-list data-links-kind={list.kind} data-complete={summary.complete ? "yes" : "no"}>
          <p data-links-title>
            {t.listTitle(list.kind, summary.complete, list.asked.length, summary.done.length)}
          </p>
          <p>{t.listOnce}</p>
          <p data-links-columns>{t.listColumns(list.kind)}</p>
          {!list.checked && <p data-links-unchecked>{t.listUnchecked}</p>}
          {summary.lost.length > 0 && <p data-links-lost>{t.listLost(list.kind, named(summary.lost))}</p>}
          {summary.replacedAgain.length > 0 && <p data-links-replaced-again>{t.listReplacedAgain(list.kind, named(summary.replacedAgain))}</p>}
          {summary.unchanged.length > 0 && <p data-links-unchanged>{t.listUnchanged(list.kind, named(summary.unchanged))}</p>}
          {summary.notCreated.length > 0 && <p data-links-not-created>{t.listNotCreated(named(summary.notCreated))}</p>}
          {summary.unknown.length > 0 && <p data-links-unknown>{t.listUnknown(named(summary.unknown))}</p>}
          {noTutor.length > 0 && <p data-links-no-tutor>{t.listNoTutor(named(noTutor))}</p>}
          <button type="button" disabled={busy || ready.length === 0} onClick={() => void download()}>{t.download(ready.length)}</button>
          {list.checked && needLinks.length > 0 && <button type="button" data-links-fill disabled={busy} onClick={() => void fillLinks(needLinks, 0)}>{t.fill(list.kind, needLinks.length)}</button>}
          {list.checked && !creating && summary.unchanged.length > 0 && <button type="button" data-links-fill-unchanged disabled={busy} onClick={() => void fillLinks(summary.unchanged, summary.unchanged.length)}>{t.fillUnchanged(list.kind, summary.unchanged.length)}</button>}
          {list.checked && summary.notCreated.length > 0 && <button type="button" data-links-make-missing disabled={busy} onClick={() => void makeMissing(summary.notCreated)}>{t.makeMissing(summary.notCreated.length)}</button>}
          {(!list.checked || summary.unknown.length > 0) && <button type="button" data-links-recheck disabled={busy} onClick={() => void checkAgain()}>{t.recheck}</button>}
          <button type="button" onClick={dismiss}>{t.dismiss}</button>
        </div>
      )}
      {recordingAvailable && (
        <p data-rooms-recording-all>
          {t.recordingAll}
          <button type="button" disabled={busy} onClick={() => void recordAll(true)}>{t.allOn}</button>
          <button type="button" disabled={busy} onClick={() => void recordAll(false)}>{t.allOff}</button>
        </p>
      )}
      {rooms !== null && rooms.length > 0 && (
        <p data-rooms-filter>
          <label><input type="checkbox" checked={onlyOccupied} onChange={(event) => setOnlyOccupied(event.target.checked)} /> {t.onlyOccupied}</label>
          <label className="admin-field"><span>{t.find}</span><input value={search} onChange={(event) => setSearch(event.target.value)} maxLength={40} placeholder={t.findExample} /></label>
          <span data-rooms-count>{t.count(visible.length, rooms.length)}</span>
        </p>
      )}
      {rooms === null ? <p>{t.loading}</p> : rooms.length === 0 ? <p>{t.noRooms}</p> : visible.length === 0 ? <p data-rooms-none>{t.noMatch}</p> : visible.map((room) => (
        <article key={room.id} className="admin-card" data-room={room.label} data-room-in-use={room.disabled ? "no" : "yes"}>
          <h2>{room.label}{room.disabled ? t.disabledMark : ""}</h2>
          {shown && shown.roomId === room.id && linkBox(shown)}
          <p>{t.roomNow(room.lesson ? time(room.lesson.endsAt) : null, room.inRoom.length, room.capacity, room.linkGeneration)}<span data-tutor-link-version={room.tutorLinkGeneration ?? 0}>{room.tutorLinkGeneration ? t.tutorVersion(room.tutorLinkGeneration) : t.noTutorLink}</span></p>
          <p data-room-settings-now={`${room.form ?? "group"}:${room.capacity}:${room.minutes ?? 120}:${room.entry ?? "approval"}`}>{t.settingsNow(room.entry === "direct", room.form === "one_to_one", room.capacity, room.minutes ?? 120)}</p>
          {room.disabled && <p role="note" data-room-disabled>{t.disabledNote}</p>}
          <p>
            <button type="button" disabled={busy} onClick={() => void act("replace_link", { room: room.id }, t.replaceLinkConfirm(room.label))}>{t.replaceLink}</button>
            <button type="button" data-replace-tutor-link disabled={busy} onClick={() => void act("replace_tutor_link", { room: room.id }, room.tutorLinkGeneration ? t.replaceTutorConfirm(room.label) : t.createTutorConfirm(room.label))}>{room.tutorLinkGeneration ? t.replaceTutor : t.createTutor}</button>
            {room.lesson && <button type="button" disabled={busy} onClick={() => void act("end_lesson", { room: room.id }, t.endLessonConfirm(room.label))}>{t.endLesson}</button>}
            {room.lesson && room.lesson.extendable !== false && <button type="button" data-room-extend disabled={busy} onClick={() => void act("extend_lesson", { room: room.id }, t.extendConfirm(room.label))}>{t.extend}</button>}
            {room.lesson && room.lesson.extendable === false && <span data-room-extend-limit>{t.extendLimit}</span>}
            {room.disabled
              ? <button type="button" disabled={busy} onClick={() => void act("enable", { room: room.id }, t.enableConfirm(room.label))}>{t.enable}</button>
              : <button type="button" disabled={busy} onClick={() => void act("disable", { room: room.id }, t.disableConfirm(room.label))}>{t.disable}</button>}
            {/* 2026-12-03 (the iHear teacher): delete a room. Refused on the server while a lesson is open
                or its last recording is not in Drive yet. */}
            <button type="button" data-room-delete disabled={busy || Boolean(room.lesson)} onClick={() => void act("delete", { room: room.id }, t.deleteConfirm(room.label))}>{t.deleteRoom}</button>
          </p>
          {/* The room's settings (the user, 2026-11-24): one-to-one or a group, how many it holds and how
              long a lesson lasts. The capacity counts for the next person let in; the length, from the
              room's next lesson. */}
          <details data-room-settings>
            <summary>{t.settings}</summary>
            <form key={`${room.id}:${room.form ?? "group"}:${room.capacity}:${room.minutes ?? 120}:${room.entry ?? "approval"}`} onSubmit={(event) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              void act("set_settings", { room: room.id, form: String(data.get("form") ?? ""), capacity: Number(data.get("capacity")), minutes: Number(data.get("minutes")), entry: String(data.get("entry") ?? "") });
            }}>
              <label className="admin-field"><span>{t.form}</span>
                <select name="form" defaultValue={room.form ?? "group"}>
                  <option value="one_to_one">{t.oneToOne}</option>
                  <option value="group">{t.group}</option>
                </select>
              </label>
              <label className="admin-field"><span>{t.entry}</span>
                <select name="entry" defaultValue={room.entry ?? "approval"}>
                  <option value="direct">{t.entryDirect}</option>
                  <option value="approval">{t.entryApproval}</option>
                </select>
              </label>
              <label className="admin-field"><span>{t.capacity}</span><input name="capacity" type="number" min={2} max={10} step={1} defaultValue={room.capacity} required /></label>
              <label className="admin-field"><span>{t.minutes}</span><input name="minutes" type="number" min={30} max={180} step={1} defaultValue={room.minutes ?? 120} required /></label>
              <button type="submit" disabled={busy}>{t.save}</button>
              <p>{t.settingsHelp}</p>
            </form>
          </details>
          {room.recording?.available && (
            <p data-room-recording={room.recording.on ? "on" : "off"}>
              {t.recordingSwitch(room.recording.on)}
              <button type="button" disabled={busy} onClick={() => void act("set_recording", { room: room.id, on: !room.recording!.on })}>{t.recordingToggle(room.recording.on)}</button>
            </p>
          )}
          {room.recording?.notice && room.recording.on && room.recording.now && (
            <p data-room-recording-state={room.recording.now.state}>
              {t.recordingOf(Boolean(room.recording.lastLesson))}{recordingWords(t, room.recording.now)}
            </p>
          )}
          {room.recording?.available && !room.recording.notice && room.lesson && (
            <div data-room-recording-now={room.recording.status ?? "unknown"}>
              <p>{t.recordingOf(false)}{room.recording.label ?? t.recordingUnknown}</p>
              {((room.recording.consentLacking?.inRoom ?? 0) > 0 || (room.recording.consentLacking?.takenOut ?? []).length > 0) && (
                <p role="note" data-room-consent-missing>{t.consentMissing(room.recording.consentLacking?.inRoom ?? 0, room.recording.consentLacking?.takenOut ?? [])}</p>
              )}
              {(room.recording.anomalies ?? []).length > 0 && <p role="alert" data-room-anomalies>{t.anomalies(named(room.recording.anomalies!.map((entry) => entry.code)))}</p>}
            </div>
          )}
          {room.recording?.available && !room.recording.notice && (
            <details data-room-roster>
              <summary>{t.roster(room.members?.length ?? 0)}</summary>
              <p role="note">{t.rosterNote}</p>
              {(room.members ?? []).length === 0 ? <p>{t.rosterEmpty}</p> : (
                <ul data-roster>
                  {(room.members ?? []).map((member) => (
                    <li key={member.code} data-roster-member={member.code}>
                      {t.member(member.name, member.code, member.passIssuedAt ? time(member.passIssuedAt) : null)}
                      <button type="button" disabled={busy} onClick={() => void act("reissue_pass", { room: room.id, code: member.code }, t.reissueConfirm(member.name, member.code))}>{t.reissue}</button>
                      <button type="button" disabled={busy} onClick={() => void act("remove_member", { room: room.id, code: member.code }, t.removeMemberConfirm(member.name, member.code))}>{t.removeMember}</button>
                    </li>
                  ))}
                </ul>
              )}
              <form aria-label={t.addMemberForm} onSubmit={(event) => { event.preventDefault(); const entry = newMember[room.id] ?? { code: "", name: "" }; void act("add_member", { room: room.id, code: entry.code, name: entry.name }).then((done) => { if (done) setNewMember((all) => ({ ...all, [room.id]: { code: "", name: "" } })); }); }}>
                <label className="admin-field"><span>{t.code}</span><input value={newMember[room.id]?.code ?? ""} onChange={(event) => setNewMember((all) => ({ ...all, [room.id]: { code: event.target.value, name: all[room.id]?.name ?? "" } }))} maxLength={20} /></label>
                <label className="admin-field"><span>{t.englishName}</span><input value={newMember[room.id]?.name ?? ""} onChange={(event) => setNewMember((all) => ({ ...all, [room.id]: { code: all[room.id]?.code ?? "", name: event.target.value } }))} maxLength={40} /></label>
                <button type="submit" disabled={busy || !(newMember[room.id]?.code ?? "").trim() || !(newMember[room.id]?.name ?? "").trim()}>{t.addMember}</button>
              </form>
            </details>
          )}
          <h3>{t.waiting}</h3>
          {room.waiting.length === 0 ? <p>{t.nobodyWaiting}</p> : (
            <ul data-waiting>
              {room.waiting.map((person) => (
                <li key={person.request} data-waiting-person={person.name}>
                  {t.waitingPerson(person.name, time(person.at), person.student ?? null)}
                  {room.recording?.available && !room.recording.notice && !person.student && (room.members ?? []).length > 0 && (
                    <label data-bind-to>{t.bindTo}
                      <select value={bindChoice(room, person) ?? ""} onChange={(event) => setBindings((all) => ({ ...all, [person.request]: event.target.value }))}>
                        <option value="">{t.bindNone}</option>
                        {(room.members ?? []).map((member) => <option key={member.code} value={member.code}>{t.bindOption(member.name, member.code)}</option>)}
                      </select>
                    </label>
                  )}
                  <button type="button" disabled={busy} onClick={() => { const chosen = bindChoice(room, person); void act("admit", { room: room.id, request: person.request, ...(chosen ? { bindTo: chosen } : {}) }, chosen ? t.admitConfirm(person.name, chosen) : undefined); }}>{t.admit}</button>
                  <button type="button" disabled={busy} onClick={() => void act("decline", { room: room.id, request: person.request }, t.declineConfirm(person.name))}>{t.decline}</button>
                </li>
              ))}
            </ul>
          )}
          <h3>{t.admitted}</h3>
          <p data-room-live={live[room.id]?.state ?? "not-asked"}>
            <button type="button" disabled={live[room.id]?.state === "asking"} onClick={() => void askLive(room.id)}>{t.live.ask}</button>
            {" "}{liveNote(live[room.id])}
          </p>
          {room.inRoom.length === 0 ? <p>{t.nobodyIn}</p> : (
            <ul data-in-room>
              {room.inRoom.map((person) => (
                <li key={person.request} data-in-room-person={person.name}>
                  {t.inPerson(person.name, person.code ?? "", person.student ? (person.boundBy === "pass" ? "pass" : "chosen") : null, person.presence ? t.presence[person.presence] : t.presenceUnknown)}
                  {live[room.id]?.state === "answered" && person.request in (live[room.id]?.people ?? {}) && (
                    <span data-live-in={live[room.id]!.people![person.request] ? "in" : "out"}>{t.live.seen(live[room.id]!.people![person.request], timeOf(live[room.id]!.at))}</span>
                  )}
                  {person.consent && <span data-consent={person.consent}>{t.dot}{t.consent[person.consent] ?? person.consent}</span>}
                  <button type="button" disabled={busy} onClick={() => void act("remove", { room: room.id, request: person.request }, t.removeConfirm(person.name, room.entry === "direct"))}>{t.removePerson}</button>
                </li>
              ))}
            </ul>
          )}
        </article>
      ))}
    </section>
  );
}
