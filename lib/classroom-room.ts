// Classroom 2.0 (2026-11-12): what the room shows, decided from the media state alone (no page, no
// SDK), so the rules can be tested without a browser. The page (app/classroom/[lessonId]) draws it.

import type { RaisedHand } from "./classroom-chat";
import type { ConnectionState, DeviceKind, DeviceState, RoomPerson, SoundState } from "./classroom-media";

// "Turn on sound" (2026-11-20): offered while connected and this page does not hear the room yet,
// by an adapter that can join the sound; not when the microphone is starting or on (its audio plays
// the room as well), nor when an offer on the page already turns the microphone on again (after a
// reconnect or a room move): that press brings the sound too.
export function soundOffered(input: { connected: boolean; canJoin: boolean; sound: SoundState; microphone: DeviceState; micOffered: boolean }): boolean {
  if (!input.connected || !input.canJoin || input.sound === "on") return false;
  if (input.microphone === "on" || input.microphone === "starting") return false;
  return !input.micOffered;
}

// What fills the main stage: the people (nobody shares), the shared screen, the whiteboard, or the
// vendor's whole classroom page (LCIC). The whiteboard wins when both are on.
export type StageMode = "people" | "share" | "board" | "embed";

export function stageModeOf(provider: string, share: string, whiteboard: string): StageMode {
  if (provider === "tencent-lcic") return "embed";
  if (whiteboard !== "none") return "board";
  if (share !== "none") return "share";
  return "people";
}

// How long a raised hand is told on top of the stage before it folds into the counts (the
// participants button and the list keep it until the hand is lowered).
export const HAND_NOTICE_MS = 4_500;

// The hands raised since the last list: each is told once. A page's own hand is never told to it.
export function newHands(before: readonly RaisedHand[], now: readonly RaisedHand[]): RaisedHand[] {
  const known = new Set(before.map((hand) => hand.id));
  return now.filter((hand) => !hand.self && !known.has(hand.id));
}

// The order of the tiles and of the participants list: the tutor first, then raised hands in the
// order they went up, then everyone else by code, and this page's own person last.
export function orderPeople(people: readonly RoomPerson[], hands: readonly RaisedHand[] = []): RoomPerson[] {
  const raised = new Map(hands.map((hand, index) => [hand.id, index]));
  const rank = (person: RoomPerson) => (person.self ? 3 : person.host ? 0 : raised.has(person.id) ? 1 : 2);
  return [...people].sort((a, b) =>
    rank(a) - rank(b)
    || (raised.get(a.id) ?? 0) - (raised.get(b.id) ?? 0)
    || a.name.localeCompare(b.name, "en")
    || a.id.localeCompare(b.id, "en"));
}

// "Tutor TEST-T01" / "Student TEST-S01": the role in the page's language and the participant code
// (never a name). The test room does not know the other person's code; then only the role shows.
export function personLabel(person: RoomPerson, words: { tutor: string; student: string }): string {
  const role = person.host ? words.tutor : words.student;
  return person.name ? `${role} ${person.name}` : role;
}

// The short mark on a tile without video: the end of the code ("TEST-S01" → "S01"), else the role's
// first letter.
export function initialsOf(person: RoomPerson, words: { tutor: string; student: string }): string {
  const tail = person.name.split("-").pop()?.trim() ?? "";
  // By characters, not UTF-16 units: a rare Chinese character (round 16) is never cut in two.
  if (tail) return [...tail].slice(0, 3).join("").toUpperCase();
  return [...(person.host ? words.tutor : words.student)][0] ?? "?";
}

// A person to enlarge on this page only: kept while they are here, dropped when they leave.
export function spotlightOf(current: string | null, people: readonly RoomPerson[]): string | null {
  return current && people.some((person) => person.id === current) ? current : null;
}

// After a reconnect (2026-11-20): joining again starts with the camera and microphone off (Zoom's
// client is released and a new one joins), and the one-to-one room said nothing; with the automatic
// reconnect the failure shows for only a few seconds, so the person may not notice they are muted.
// The room follows its connection: "lost" once a connected room is no longer connected (Zoom's own
// reconnect, a failure, a move to another room), "back" when it is connected again after that.
export function connectionStep(lost: boolean, before: ConnectionState, now: ConnectionState): { lost: boolean; back: boolean } {
  if (now === "connected") return { lost: false, back: lost };
  return { lost: lost || before === "connected", back: false };
}

// What to offer to turn on again once back: what the person had turned on with their own presses
// and is off now. A blocked or failed device is not offered (it has its own help and its own "Try
// again"); one starting or on needs nothing. The microphone comes first: its sound needs the press.
export function devicesToOffer(wanted: Readonly<Record<DeviceKind, boolean>> | null, devices: Readonly<Record<DeviceKind, DeviceState>>): DeviceKind[] {
  if (!wanted) return [];
  return (["microphone", "camera"] as const).filter((kind) => wanted[kind] && devices[kind] === "off");
}

// Round 18h (the user, seventh real-Zoom sitting, 2026-11-28: with ten people a phone's row is full;
// they chose 「說話的人優先」): which people a short row shows on a phone, the rest waiting in
// "N more". In order: this page's own person; the one enlarged on this page; the last one who spoke;
// the anchor (the host, else the earliest still here with a camera on, else the earliest); then the
// others in the order they came, cameras on first. `people` comes in the order they came.
export function stripPicks(people: readonly RoomPerson[], lastSpeaker: string | null, limit: number, spotlight: string | null = null): Set<string> {
  const picks = new Set<string>();
  const here = new Map(people.map((person) => [person.id, person]));
  const add = (id: string | null | undefined) => {
    if (id && picks.size < limit && here.has(id)) picks.add(id);
  };
  const others = people.filter((person) => !person.self);
  add(people.find((person) => person.self)?.id);
  add(spotlight);
  add(lastSpeaker);
  add((others.find((person) => person.host) ?? others.find((person) => person.camera) ?? others[0])?.id);
  for (const person of others.filter((item) => item.camera)) add(person.id);
  for (const person of others) add(person.id);
  return picks;
}

// 2026-12-03 (the user: with three or more people in a room the faces became small, the tiles in one
// thin row): on a computer the people view lays its tiles out in the number of columns that makes them
// largest in the box the people have (width × height, without its padding), 16:9 each, `gap` pixels
// apart. Near-equal sizes (within half a pixel) take the layout with fewer empty places, then the one
// with fewer columns. An empty box (not measured yet) gives one column.
export function galleryLayout(count: number, width: number, height: number, gap = 10, ratio = 16 / 9): { cols: number; rows: number; tile: number } {
  const total = Math.max(1, Math.floor(count));
  let best = { cols: 1, rows: total, tile: -1, empty: 0 };
  for (let cols = 1; cols <= total; cols += 1) {
    const rows = Math.ceil(total / cols);
    const byWidth = (width - (cols - 1) * gap) / cols;
    const byHeight = ((height - (rows - 1) * gap) / rows) * ratio;
    const tile = Math.max(0, Math.min(byWidth, byHeight));
    const empty = cols * rows - total;
    if (tile > best.tile + 0.5 || (tile >= best.tile - 0.5 && empty < best.empty)) best = { cols, rows, tile, empty };
  }
  return { cols: best.cols, rows: best.rows, tile: Math.floor(best.tile) };
}
