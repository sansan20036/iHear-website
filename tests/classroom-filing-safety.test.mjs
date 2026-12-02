import { describe, expect, test } from "vitest";

// 2026-12-03 (the user: 「不然錄影失敗或是無法上傳到 Google Drive 就不太好了」): the owners' Drive card
// warns before the Drive is full or the grant lapses, and the owners' pages keep a part-way recording
// moving to Drive. The page-side checks are in tests/classroom-fixed-rooms.smoke.mjs (R12); these are
// the words and the ticking rule on their own. No network, no account.

const { spaceWords, expiryWords, LESSON_BYTES, SPACE_WARN_BYTES, SPACE_LOW_BYTES, EXPIRY_WARN_MS } = await import("../app/admin/classrooms/rooms/drive-words");
const { drainFiling, DRAIN_MAX_TICKS } = await import("../app/admin/classrooms/filing-ticker");

const GIB = 1024 ** 3;
const when = (iso) => `<${iso}>`;

describe("the Drive card's space line", () => {
  test("plenty of room: a plain line with the GB left and about how many 2-hour lessons fit", () => {
    const words = spaceWords({ limit: 15 * GIB, usage: 3 * GIB });
    expect(words.level).toBe("ok");
    expect(words.text).toContain("還有 12.0 GB 可用");
    expect(words.text).toContain(`大約還能存 ${Math.floor((12 * GIB) / LESSON_BYTES)} 堂`);
    expect(words.text).toContain("Gmail 和 Google 相簿也算在內");
  });

  test("under 5 GB: a warning (yellow) that says what happens when it runs out; under 1 GB: nearly full (red)", () => {
    const warn = spaceWords({ limit: 15 * GIB, usage: 15 * GIB - (SPACE_WARN_BYTES - 1) });
    expect(warn.level).toBe("warn");
    expect(warn.text).toContain("只剩 5.0 GB");
    expect(warn.text).toContain("新的錄影會先留在 Zoom 雲端；清出空間後，網站會自動再存");
    expect(spaceWords({ limit: 15 * GIB, usage: 15 * GIB - SPACE_WARN_BYTES }).level).toBe("ok");
    const low = spaceWords({ limit: 15 * GIB, usage: 15 * GIB - 300 * 1024 ** 2 });
    expect(low.level).toBe("low");
    expect(low.text).toContain("快滿了：只剩 0.3 GB");
    expect(low.text).toContain("大約還能存 1 堂");
    expect(spaceWords({ limit: 15 * GIB, usage: 15 * GIB - SPACE_LOW_BYTES }).level).toBe("warn");
  });

  test("over the limit counts as none left; no fixed limit and no answer from Google say so or nothing", () => {
    const over = spaceWords({ limit: 15 * GIB, usage: 16 * GIB });
    expect(over.level).toBe("low");
    expect(over.text).toContain("只剩 0.0 GB");
    expect(over.text).toContain("大約還能存 0 堂");
    expect(spaceWords({ limit: null, usage: 40 * GIB })).toEqual({ level: "ok", text: "這個 Google 帳號的儲存空間沒有固定上限。" });
    expect(spaceWords(null)).toBeNull();
    expect(spaceWords(undefined)).toBeNull();
  });
});

describe("the Drive card's grant line", () => {
  const ends = "2026-12-10T02:07:00.000Z";
  const at = Date.parse(ends);

  test("more than 2 days left: nothing extra (the card already says when it ends)", () => {
    expect(expiryWords(ends, at - EXPIRY_WARN_MS - 1, when)).toBeNull();
  });

  test("the last 2 days: a warning with the hours left, the time, and 「重新連接」 with the same account", () => {
    const words = expiryWords(ends, at - EXPIRY_WARN_MS, when);
    expect(words.level).toBe("warn");
    expect(words.text).toContain("再過大約 48 小時就到期");
    expect(words.text).toContain(`<${ends}>`);
    expect(words.text).toContain("重新連接");
    expect(words.text).toContain("同一個 Google 帳號");
    expect(expiryWords(ends, at - 10 * 60 * 1000, when).text).toContain("再過大約 1 小時");
  });

  test("past the end: a problem (red) saying new recordings stay in Zoom until it is reconnected; no or bad time: nothing", () => {
    const words = expiryWords(ends, at, when);
    expect(words.level).toBe("low");
    expect(words.text).toContain("已經在");
    expect(words.text).toContain("會先留在 Zoom 雲端");
    expect(expiryWords(null, at, when)).toBeNull();
    expect(expiryWords("not a time", at, when)).toBeNull();
  });
});

describe("a part-way recording keeps moving: ticks back to back", () => {
  const answers = (...list) => {
    const asked = [];
    return { asked, tick: async () => { asked.push(list.length); return list.shift() ?? { continued: 0, filingOpen: 0 }; } };
  };

  test("while the last tick stopped part-way (continued), the next is asked at once; it stops when one finishes", async () => {
    const server = answers({ continued: 1, filingOpen: 1 }, { continued: 1, filingOpen: 1 }, { continued: 0, filingOpen: 0 });
    const { last, ticks } = await drainFiling({ continued: 1, filingOpen: 1 }, server.tick);
    expect(ticks).toBe(3);
    expect(last).toEqual({ continued: 0, filingOpen: 0 });
  });

  test("a tick that moved nothing part-way (finished, or another page is moving it) asks for no more", async () => {
    const server = answers();
    expect(await drainFiling({ continued: 0, filingOpen: 1 }, server.tick)).toEqual({ last: { continued: 0, filingOpen: 1 }, ticks: 0 });
    expect(await drainFiling({ filingOpen: 1 }, server.tick)).toMatchObject({ ticks: 0 });
    expect(server.asked).toEqual([]);
  });

  test("at most DRAIN_MAX_TICKS in a row, and none after the page is gone; a failed tick ends the run (the next regular tick carries on)", async () => {
    const endless = async () => ({ continued: 1, filingOpen: 1 });
    expect((await drainFiling({ continued: 1 }, endless)).ticks).toBe(DRAIN_MAX_TICKS);
    expect((await drainFiling({ continued: 1 }, endless, { max: 3 })).ticks).toBe(3);
    let n = 0;
    expect((await drainFiling({ continued: 1 }, async () => { n += 1; return { continued: 1 }; }, { stopped: () => n >= 2 })).ticks).toBe(2);
    await expect(drainFiling({ continued: 1 }, async () => { throw new Error("429"); })).rejects.toThrow("429");
  });
});
