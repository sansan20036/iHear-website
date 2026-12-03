import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

// 2026-12-03 (the user: 「選英文(EN)，還是顯示中文」): the fixed rooms' page and its Drive card speak the
// admin's language. Traditional Chinese is the source; English is written by hand; Simplified Chinese is
// made from the Traditional by scripts/sync-simplified-copy.mjs. The page-side check (the EN switch on the
// page) is R13 in tests/classroom-fixed-rooms.smoke.mjs.

const { ROOMS_COPY } = await import("../app/admin/classrooms/rooms/rooms-copy");
const { DRIVE_COPY, FOLDER_NAME, LOCALE_TAG, spaceWords, expiryWords } = await import("../app/admin/classrooms/rooms/drive-words");
const { DRIVE_FOLDER_NAME } = await import("../lib/classroom-drive-grant");
const { outOfDate, withSimplified } = await import("../scripts/sync-simplified-copy.mjs");

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHINESE = /[　-〿㐀-鿿＀-￯]/;
const LOCALES = ["en", "zhHant", "zhHans"];

// Every word's place, and for words made from values, how many values it takes.
function shape(value, at = "") {
  if (typeof value === "function") return [`${at}()${value.length}`];
  if (value && typeof value === "object") return Object.keys(value).sort().flatMap((key) => shape(value[key], `${at}.${key}`));
  return [`${at}:${typeof value}`];
}

describe("every admin language has every word", () => {
  test.each([["the fixed rooms' page", ROOMS_COPY], ["the Drive card", DRIVE_COPY]])("%s: the same words, taking the same values, in en, zhHant and zhHans", (_, copy) => {
    expect(Object.keys(copy).sort()).toEqual([...LOCALES].sort());
    const traditional = shape(copy.zhHant);
    expect(traditional.length).toBeGreaterThan(20);
    expect(shape(copy.en)).toEqual(traditional);
    expect(shape(copy.zhHans)).toEqual(traditional);
  });

  test("every error the server answers with has words in every language", () => {
    const codes = Object.keys(ROOMS_COPY.zhHant.errors);
    expect(codes).toContain("LESSON_IN_PROGRESS");
    expect(codes).toContain("RECORDING_NOT_FILED");
    for (const locale of LOCALES) for (const code of codes) expect(ROOMS_COPY[locale].errors[code], `${locale} ${code}`).toMatch(/\S/);
  });

  test("times are written the way each language writes them", () => {
    expect(LOCALE_TAG).toEqual({ en: "en-US", zhHant: "zh-TW", zhHans: "zh-CN" });
  });
});

describe("English has no Chinese in it", () => {
  // The English blocks as written (a word made from values is checked as its code is written).
  const englishBlock = (file, start) => {
    const text = readFileSync(path.join(root, file), "utf8");
    const from = text.indexOf(start);
    const to = text.indexOf("// <zhHans>", from);
    expect(from).toBeGreaterThan(0);
    expect(to).toBeGreaterThan(from);
    return text.slice(from, to);
  };

  test.each([
    ["app/admin/classrooms/rooms/rooms-copy.ts", "const en: RoomsCopy = {"],
    ["app/admin/classrooms/rooms/drive-words.ts", "const en: DriveCopy = {"],
  ])("%s", (file, start) => {
    const lines = englishBlock(file, start).split(/\r?\n/).filter((line) => CHINESE.test(line));
    expect(lines).toEqual([]);
  });

  test("words made from values come out in English", () => {
    const en = ROOMS_COPY.en;
    expect(en.title).toBe("Fixed rooms");
    expect(en.roomNow("10:30 PM", 2, 10, 3)).toBe("Lesson on, until 10:30 PM at the latest · 2/10 in the room · student link version 3 · ");
    expect(en.roomNow(null, 0, 10, 1)).toContain("No lesson now");
    expect(en.count(3, 12)).toBe("Showing 3 of 12 rooms");
    expect(en.count(1, 1)).toBe("Showing 1 of 1 room");
    expect(en.recordingNow.stored(1)).toBe("Saved to Google Drive (1 part)");
    expect(en.recordingNow.processing(3, 1)).toBe("Processing (3 parts, 1 saved)");
    expect(en.filingOpen(1)).toContain("1 lesson still has a recording on the way to Google Drive");
    expect(en.filingOpen(2)).toContain("2 lessons still have recordings");
    expect(en.labels(["Room1", "Room2"])).toBe(" (Room1, Room2)");
    expect(en.labels(Array.from({ length: 12 }, (_, index) => `Room${index + 1}`))).toBe(" (Room1, Room2, Room3, Room4, Room5, Room6, Room7, Room8, Room9, Room10 … 12 in all)");
    expect(en.labels([])).toBe("");
    expect(en.live.answered(1, 0, "10:00:00 PM")).toBe("Zoom says 1 person is in the room now (10:00:00 PM).");
    expect(en.deleteConfirm("Room 2")).toContain("Delete “Room 2”?");
    expect(en.removeConfirm("Amy", true)).toContain("Enter directly");
  });

  test("the Drive card's warnings in English: space left and the grant's end", () => {
    const GIB = 1024 ** 3;
    const ok = spaceWords({ limit: 15 * GIB, usage: 3 * GIB }, "en");
    expect(ok).toEqual({ level: "ok", text: expect.stringContaining("Google Drive has 12.0 GB free") });
    expect(ok.text).toContain("room for about 61 more lesson(s)");
    expect(spaceWords({ limit: 15 * GIB, usage: 15 * GIB - 3 * GIB }, "en")).toEqual({ level: "warn", text: expect.stringContaining("Only 3.0 GB left on Google Drive") });
    expect(spaceWords({ limit: 15 * GIB, usage: 15 * GIB - 0.5 * GIB }, "en")).toEqual({ level: "low", text: expect.stringContaining("Google Drive is nearly full: only 0.5 GB left") });
    expect(spaceWords({ limit: null, usage: 0 }, "en")).toEqual({ level: "ok", text: "This Google account's storage has no fixed limit." });
    const ends = "2026-12-10T02:07:00.000Z";
    const when = (iso) => `<${iso}>`;
    expect(expiryWords(ends, Date.parse(ends) - 20.5 * 3_600_000, when, "en")).toEqual({ level: "warn", text: expect.stringContaining("ends in about 20 hour(s)") });
    expect(expiryWords(ends, Date.parse(ends), when, "en")).toEqual({ level: "low", text: expect.stringContaining("Press “Reconnect” now") });
    // Without a language: Traditional Chinese, as before.
    expect(spaceWords({ limit: 15 * GIB, usage: 3 * GIB }).text).toContain("還有 12.0 GB 可用");
  });

  test("the Drive folder is named as the site names it, in every language", () => {
    expect(FOLDER_NAME).toBe(DRIVE_FOLDER_NAME);
    for (const locale of LOCALES) expect(DRIVE_COPY[locale].howToConnect).toContain(DRIVE_FOLDER_NAME);
  });
});

describe("Simplified Chinese is made from the Traditional", () => {
  test("every file's Simplified block is what the Traditional block makes now", () => {
    expect(outOfDate()).toEqual([]);
  });

  test("only Chinese characters change: the code is copied as it is", () => {
    const source = [
      "// <zhHant>",
      "const zhHant = {",
      "  title: \"錄影存放位置（Google 雲端硬碟）\",",
      "  count: (shown: number) => `顯示 ${shown} 間`,",
      "};",
      "// </zhHant>",
      "// <zhHans> made by the script",
      "old words",
      "// </zhHans>",
      "",
    ].join("\n");
    const made = withSimplified(source);
    expect(made).toContain("const zhHans: typeof zhHant = {\n  title: \"录像存放位置（Google 云端硬盘）\",\n  count: (shown: number) => `显示 ${shown} 间`,\n};\n// </zhHans>");
    expect(made).not.toContain("old words");
    expect(withSimplified(made)).toBe(made);
    expect(() => withSimplified("no blocks")).toThrow(/zhHant/);
  });

  test("the Simplified words read as Simplified", () => {
    expect(ROOMS_COPY.zhHans.title).toBe("固定教室");
    // Taiwan's 線上 (online) is the Mainland's 在线.
    expect(ROOMS_COPY.zhHans.back).toBe("← 在线教室");
    expect(ROOMS_COPY.zhHans.deleteRoom).toBe("删除这间教室");
    expect(DRIVE_COPY.zhHans.title).toBe("录像存放位置（Google 云端硬盘）");
    for (const locale of ["zhHant", "zhHans"]) expect(ROOMS_COPY[locale].errors.LESSON_IN_PROGRESS).toMatch(CHINESE);
  });
});
