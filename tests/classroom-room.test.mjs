import { describe, expect, test } from "vitest";

import { connectionStep, devicesToOffer, galleryLayout, HAND_NOTICE_MS, initialsOf, newHands, orderPeople, personLabel, soundOffered, spotlightOf, stageModeOf, stripPicks } from "../lib/classroom-room";
import { SYNTHETIC_SCENARIOS } from "../lib/classroom-media";

const { roomCopy } = await import("../app/classroom/[lessonId]/classroom-copy");
const { ROOM_COPY } = await import("../app/classroom/r/[roomId]/room-copy");

// Classroom 2.0 (2026-11-12): the room's layout rules, from the media state alone. Synthetic people
// with test codes only; nothing here touches a page, an SDK or the network.

const words = { tutor: "小老師", student: "學生" };
const person = (id, extra = {}) => ({ id, name: id, host: false, self: false, camera: true, microphone: true, video: "shown", ...extra });

describe("Classroom 2.0: what the room shows", () => {
  test("the stage shows the whiteboard, else the shared screen, else the people; Tencent's classroom is its own page", () => {
    expect(stageModeOf("zoom-video-sdk", "none", "none")).toBe("people");
    expect(stageModeOf("zoom-video-sdk", "receiving", "none")).toBe("share");
    expect(stageModeOf("zoom-video-sdk", "sending", "none")).toBe("share");
    expect(stageModeOf("zoom-video-sdk", "receiving", "viewing")).toBe("board");
    expect(stageModeOf("synthetic", "none", "presenting")).toBe("board");
    expect(stageModeOf("tencent-lcic", "receiving", "viewing")).toBe("embed");
  });

  test("a raised hand is told once, never to the page that raised it, and a hand raised again after lowering is told again", () => {
    const one = { id: "2", name: "TEST-S01", self: false };
    const own = { id: "1", name: "", self: true };
    expect(newHands([], [one, own])).toEqual([one]);
    expect(newHands([one], [one])).toEqual([]);
    expect(newHands([one], [])).toEqual([]);
    expect(newHands([], [one])).toEqual([one]);
    // A few seconds on top of the stage (3 to 5, as decided), then the counts keep it.
    expect(HAND_NOTICE_MS).toBeGreaterThanOrEqual(3_000);
    expect(HAND_NOTICE_MS).toBeLessThanOrEqual(5_000);
  });

  test("the tutor comes first, then raised hands in the order they went up, then the others by code, and this page's own person last", () => {
    const people = [person("TEST-S03"), person("me", { self: true, name: "TEST-S01" }), person("TEST-S02"), person("TEST-T01", { host: true }), person("TEST-S04")];
    expect(orderPeople(people).map(item => item.id)).toEqual(["TEST-T01", "TEST-S02", "TEST-S03", "TEST-S04", "me"]);
    const hands = [{ id: "TEST-S04", name: "TEST-S04", self: false }, { id: "TEST-S03", name: "TEST-S03", self: false }];
    expect(orderPeople(people, hands).map(item => item.id)).toEqual(["TEST-T01", "TEST-S04", "TEST-S03", "TEST-S02", "me"]);
    // The tutor's own page: the tutor is this page's person, so last.
    const tutorsView = [person("TEST-T01", { host: true, self: true }), person("TEST-S01")];
    expect(orderPeople(tutorsView).map(item => item.id)).toEqual(["TEST-S01", "TEST-T01"]);
    expect(people.map(item => item.id)).toEqual(["TEST-S03", "me", "TEST-S02", "TEST-T01", "TEST-S04"]);
  });

  test("a tile says the role and the participant code, never more; the short mark is the end of the code", () => {
    expect(personLabel(person("TEST-T01", { host: true }), words)).toBe("小老師 TEST-T01");
    expect(personLabel(person("TEST-S01"), words)).toBe("學生 TEST-S01");
    // The test room does not know the other person's code.
    expect(personLabel(person("remote", { name: "" }), words)).toBe("學生");
    expect(initialsOf(person("TEST-S01"), words)).toBe("S01");
    expect(initialsOf(person("x", { name: "abcd" }), words)).toBe("ABC");
    expect(initialsOf(person("remote", { name: "", host: true }), words)).toBe("小");
    expect(initialsOf(person("remote", { name: "" }), { tutor: "Tutor", student: "Student" })).toBe("S");
  });

  test("a person enlarged on this page stays enlarged only while they are in the room", () => {
    const people = [person("TEST-S01"), person("TEST-S02")];
    expect(spotlightOf("TEST-S02", people)).toBe("TEST-S02");
    expect(spotlightOf("TEST-S09", people)).toBeNull();
    expect(spotlightOf(null, people)).toBeNull();
  });
});

// 2026-11-20: after a reconnect the camera and microphone are off, and the one-to-one room now says
// so. The connection's states as the page hears them, one at a time (the adapters never repeat one).
const replay = (states) => {
  let lost = false, before = "idle";
  const backs = [];
  for (const state of states) {
    const step = connectionStep(lost, before, state);
    lost = step.lost;
    before = state;
    backs.push(step.back);
  }
  return { backs, lost };
};

describe("after a reconnect: what the room offers to turn on again", () => {
  test("RJ-1: the first join is no reconnect; Zoom's own reconnect, a failure with joining again, and a move are", () => {
    expect(replay(["connecting", "connected"]).backs).toEqual([false, false]);
    // Zoom reconnects by itself.
    expect(replay(["connecting", "connected", "reconnecting", "connected"]).backs).toEqual([false, false, false, true]);
    // Zoom gives up; the page (or "Connect again") joins again.
    expect(replay(["connecting", "connected", "failed", "connecting", "connected"]).backs).toEqual([false, false, false, false, true]);
    // Reconnecting, then failing, then joined again: offered once.
    expect(replay(["connecting", "connected", "reconnecting", "failed", "connecting", "connected"]).backs.filter(Boolean)).toHaveLength(1);
    // A move to another room (D-5) joins again straight from "connected".
    expect(replay(["connecting", "connected", "connecting", "connected"]).backs).toEqual([false, false, false, true]);
    // A first join that failed and was tried again: nothing was on before, nothing is offered.
    expect(replay(["connecting", "failed", "connecting", "connected"]).backs).toEqual([false, false, false, false]);
    // Still down at the end: lost, not back.
    expect(replay(["connecting", "connected", "failed"])).toEqual({ backs: [false, false, false], lost: true });
  });

  test("RJ-2: only what the person had turned on and is off now; the microphone first", () => {
    const off = { camera: "off", microphone: "off" };
    expect(devicesToOffer(null, off)).toEqual([]);
    expect(devicesToOffer({ camera: false, microphone: false }, off)).toEqual([]);
    expect(devicesToOffer({ camera: true, microphone: true }, off)).toEqual(["microphone", "camera"]);
    expect(devicesToOffer({ camera: true, microphone: false }, off)).toEqual(["camera"]);
    expect(devicesToOffer({ camera: false, microphone: true }, off)).toEqual(["microphone"]);
    // On or starting needs nothing; blocked or failed has its own help and its own "Try again".
    for (const state of ["on", "starting", "denied", "unavailable", "failed"]) {
      expect(devicesToOffer({ camera: true, microphone: true }, { camera: state, microphone: state }), state).toEqual([]);
    }
    expect(devicesToOffer({ camera: true, microphone: true }, { camera: "on", microphone: "off" })).toEqual(["microphone"]);
  });

  test("RJ-3: the offer in all three languages names what is off, each in its own script", () => {
    for (const locale of ["en", "zhHant", "zhHans"]) {
      const text = roomCopy[locale];
      for (const key of ["both", "camera", "microphone"]) expect(String(text.rejoinDevices?.[key] ?? "").length, `${locale}.rejoinDevices.${key}`).toBeGreaterThan(0);
      for (const key of ["rejoinTurnOn", "rejoinNotNow"]) expect(String(text[key] ?? "").length, `${locale}.${key}`).toBeGreaterThan(0);
      const says = (value, word) => value.toLowerCase().includes(word.toLowerCase());
      expect(says(text.rejoinDevices.camera, text.camera) && !says(text.rejoinDevices.camera, text.microphone), `${locale} camera`).toBe(true);
      expect(says(text.rejoinDevices.microphone, text.microphone) && !says(text.rejoinDevices.microphone, text.camera), `${locale} microphone`).toBe(true);
      expect(says(text.rejoinDevices.both, text.camera) && says(text.rejoinDevices.both, text.microphone), `${locale} both`).toBe(true);
    }
    // The question names the button that answers it.
    for (const locale of ["zhHant", "zhHans"]) for (const key of ["both", "camera", "microphone"]) expect(roomCopy[locale].rejoinDevices[key]).toContain(roomCopy[locale].rejoinTurnOn);
    const words = (locale) => { const t = roomCopy[locale]; return [...Object.values(t.rejoinDevices), t.rejoinTurnOn, t.rejoinNotNow].join(" "); };
    expect(words("en")).not.toMatch(/\p{Script=Han}/u);
    expect(words("zhHant")).not.toMatch(/[这个页标签设备进们说时间开关请显视频务连线摄头对听吗启]/u);
    expect(words("zhHans")).not.toMatch(/[這個頁標籤設備進們說時間開關請顯視頻螢務連線攝頭對聽嗎啟]/u);
  });
});

// 2026-11-20: "Turn on sound" — nobody heard the room before pressing the microphone.
describe("Turn on sound: when the room offers it, and what it says", () => {
  const base = { connected: true, canJoin: true, sound: "off", microphone: "off", micOffered: false };
  test("SB-10: offered while connected and silent, by an adapter that can; not when the microphone (or an offer to turn it on) brings the sound", () => {
    expect(soundOffered(base)).toBe(true);
    expect(soundOffered({ ...base, sound: "joining" })).toBe(true);
    expect(soundOffered({ ...base, sound: "failed" })).toBe(true);
    expect(soundOffered({ ...base, sound: "on" })).toBe(false);
    expect(soundOffered({ ...base, connected: false })).toBe(false);
    expect(soundOffered({ ...base, canJoin: false })).toBe(false);
    expect(soundOffered({ ...base, microphone: "on" })).toBe(false);
    expect(soundOffered({ ...base, microphone: "starting" })).toBe(false);
    expect(soundOffered({ ...base, micOffered: true })).toBe(false);
    // A blocked microphone: the sound is still offered, and its failure is explained.
    for (const microphone of ["denied", "unavailable", "failed"]) expect(soundOffered({ ...base, microphone }), microphone).toBe(true);
  });

  test("SB-11: the words in all three languages, each in its own script; they promise a muted microphone and name the button", () => {
    for (const locale of ["en", "zhHant", "zhHans"]) {
      const text = roomCopy[locale];
      for (const key of ["off", "short", "capture", "autoplay", "error", "turnOn", "joining"]) expect(String(text.sound?.[key] ?? "").length, `${locale}.sound.${key}`).toBeGreaterThan(0);
      // The phone's short line is short, and still promises the muted microphone.
      expect([...text.sound.short].length, `${locale}.sound.short`).toBeLessThanOrEqual(60);
      for (const key of ["off", "capture", "autoplay", "error"]) expect(text.sound[key], `${locale}.sound.${key} names the button`).toContain(text.sound.turnOn);
      // Every test scenario has its button label.
      for (const scenario of SYNTHETIC_SCENARIOS) expect(String(text.scenario[scenario] ?? "").length, `${locale}.scenario.${scenario}`).toBeGreaterThan(0);
    }
    for (const key of ["off", "short"]) {
      expect(roomCopy.en.sound[key]).toMatch(/microphone stays muted/);
      expect(roomCopy.zhHant.sound[key]).toContain("麥克風會保持靜音");
      expect(roomCopy.zhHans.sound[key]).toContain("麦克风会保持静音");
    }
    const words = (locale) => [...Object.values(roomCopy[locale].sound), roomCopy[locale].scenario["sound-blocked"]].join(" ");
    expect(words("en")).not.toMatch(/\p{Script=Han}/u);
    expect(words("zhHant")).not.toMatch(/[这个页标签设备进们说时间开关请显视频务连线摄头对听吗启声没浏览挡试启置刷]/u);
    expect(words("zhHans")).not.toMatch(/[這個頁標籤設備進們說時間開關請顯視頻螢務連線攝頭對聽嗎啟聲沒瀏覽擋試設]/u);
  });
});

// Round 18h (the user, 2026-11-28: 「說話的人優先」): a phone's short row of people.
describe("who a phone's short row shows (speaker first)", () => {
  // In the order they came: two students without a camera came before the tutor.
  const room = [person("TEST-S05", { camera: false }), person("TEST-S06", { camera: false }), person("TEST-S01"), person("me", { self: true }), person("TEST-S02"), person("TEST-S03"), person("TEST-S04")];
  const ids = (set) => [...set];

  test("STRIP-1: this page's person, the last speaker, then the anchor: the earliest with a camera on when nobody hosts", () => {
    expect(ids(stripPicks(room, "TEST-S03", 3))).toEqual(["me", "TEST-S03", "TEST-S01"]);
    // Nobody has spoken yet: the anchor, then the others with a camera on, in the order they came.
    expect(ids(stripPicks(room, null, 3))).toEqual(["me", "TEST-S01", "TEST-S02"]);
    // The speaker changes: the row follows.
    expect(ids(stripPicks(room, "TEST-S04", 3))).toEqual(["me", "TEST-S04", "TEST-S01"]);
    // This page's own voice does not take a place twice.
    expect(ids(stripPicks(room, "me", 3))).toEqual(["me", "TEST-S01", "TEST-S02"]);
  });

  test("STRIP-2: a host is the anchor; the one enlarged on this page stays; a speaker who left is skipped; six places in the people view", () => {
    const hosted = room.map((item) => (item.id === "TEST-S06" ? { ...item, host: true } : item));
    expect(ids(stripPicks(hosted, "TEST-S03", 3))).toEqual(["me", "TEST-S03", "TEST-S06"]);
    expect(ids(stripPicks(room, "TEST-S03", 3, "TEST-S04"))).toEqual(["me", "TEST-S04", "TEST-S03"]);
    expect(ids(stripPicks(room, "TEST-GONE", 3))).toEqual(["me", "TEST-S01", "TEST-S02"]);
    expect(ids(stripPicks(room, "TEST-S06", 6))).toEqual(["me", "TEST-S06", "TEST-S01", "TEST-S02", "TEST-S03", "TEST-S04"]);
    // Fewer people than places: everyone.
    expect(stripPicks(room.slice(0, 3), null, 6).size).toBe(3);
  });
});

// 2026-12-03 (the user: with three or more people the faces became small, in one thin row): a computer's
// people view takes the columns that make the tiles largest in the people's box.
describe("the people view on a computer: the columns that make the tiles largest", () => {
  const layout = (...args) => { const { cols, rows } = galleryLayout(...args); return [cols, rows]; };

  test("GALLERY-1: three or four people take two rows of two in a wide box, larger than one row of three or four", () => {
    // 1416 × 640: the people's box of a 1440 × 900 page with no panel open.
    expect(galleryLayout(3, 1416, 640)).toEqual({ cols: 2, rows: 2, tile: 560 });
    expect(galleryLayout(4, 1416, 640)).toEqual({ cols: 2, rows: 2, tile: 560 });
    // One row of three, as before, made each tile (1416 − 2 × 10) / 3 = 465 px wide.
    expect(galleryLayout(3, 1416, 640).tile).toBeGreaterThan(465);
  });

  test("GALLERY-2: more people take more columns; a narrower box (a panel open) takes the shape that still fits best", () => {
    expect(layout(6, 1416, 640)).toEqual([3, 2]);
    expect(layout(7, 1416, 640)).toEqual([3, 3]);
    expect(layout(10, 1416, 640)).toEqual([4, 3]);
    expect(layout(7, 1000, 640)).toEqual([3, 3]);
    // A tall, narrow box: one column.
    expect(layout(3, 400, 900)).toEqual([1, 3]);
    // Every tile fits the box: its columns across, its rows down, with the gaps.
    for (const [count, width, height] of [[3, 1416, 640], [5, 1200, 700], [7, 1000, 640], [12, 1880, 900], [3, 1100, 420]]) {
      const { cols, rows, tile } = galleryLayout(count, width, height);
      expect(cols * tile + (cols - 1) * 10, `${count} in ${width}×${height}`).toBeLessThanOrEqual(width);
      expect(rows * (tile * 9 / 16) + (rows - 1) * 10, `${count} in ${width}×${height}`).toBeLessThanOrEqual(height);
      expect(cols * rows).toBeGreaterThanOrEqual(count);
      expect((cols - 1) * rows).toBeLessThan(count);
    }
  });

  test("GALLERY-3: near-equal sizes take fewer empty places; an unmeasured box gives one column", () => {
    // Two rows of two (one place empty) are 0.4 px larger than one row of three: the full row wins.
    expect(layout(3, 1000, 378)).toEqual([3, 1]);
    // 2 px larger: two rows of two.
    expect(layout(3, 1000, 380)).toEqual([2, 2]);
    expect(galleryLayout(5, 0, 0)).toEqual({ cols: 1, rows: 5, tile: 0 });
    expect(galleryLayout(0, 800, 600)).toMatchObject({ cols: 1, rows: 1 });
  });
});

// 2026-12-03 (the user, with the teacher): one plain help line, no particular person to call; and the
// sharer's own picture, large unless made small.
describe("the help line and the sharer's preview, in three languages", () => {
  test("HELP-1: the door and the classroom say the same line, each language in its own script", () => {
    // The contact details themselves are in each class notice (the teacher, 12/03): the line points there.
    expect(roomCopy.zhHant.helpContact).toBe("有問題請聯絡 iHear Team（簡訊、LINE、WeChat 等），聯絡方式詳見上課通知。");
    expect(roomCopy.zhHans.helpContact).toBe("有问题请联系 iHear Team（短信、LINE、WeChat 等），联系方式详见上课通知。");
    expect(roomCopy.en.helpContact).toBe("Questions or problems? Please contact the iHear Team (text message, LINE, WeChat, etc.). The contact details are in your class notice.");
    // No address of any kind on the page: no email, no phone number, no link.
    for (const locale of ["en", "zhHant", "zhHans"]) expect(roomCopy[locale].helpContact, locale).not.toMatch(/@|https?:|\d{3}/);
    for (const locale of ["en", "zhHant", "zhHans"]) expect(ROOM_COPY[locale].help, locale).toBe(roomCopy[locale].helpContact);
  });

  test("HELP-2: the preview's button and tip in each language's own script", () => {
    expect([roomCopy.zhHant.ownShareSmaller, roomCopy.zhHant.ownShareLarger]).toEqual(["縮小預覽", "放大預覽"]);
    expect([roomCopy.zhHans.ownShareSmaller, roomCopy.zhHans.ownShareLarger]).toEqual(["缩小预览", "放大预览"]);
    expect([roomCopy.en.ownShareSmaller, roomCopy.en.ownShareLarger]).toEqual(["Smaller preview", "Larger preview"]);
    const words = (locale) => [roomCopy[locale].ownShareSmaller, roomCopy[locale].ownShareLarger, roomCopy[locale].ownShareTip, roomCopy[locale].helpContact].join(" ");
    expect(words("en")).not.toMatch(/\p{Script=Han}/u);
    expect(words("zhHant")).not.toMatch(/[览缩预览联系请题问个屏复简详见课]/u);
    expect(words("zhHans")).not.toMatch(/[覽縮預聯絡請題問個螢複簡詳見課]/u);
  });
});
