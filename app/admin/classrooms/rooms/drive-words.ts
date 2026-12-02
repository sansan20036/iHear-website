// 2026-12-03 (the user: 「不然錄影失敗或是無法上傳到 Google Drive 就不太好了」): what the owners' Drive
// card says ahead of time, so nobody first learns of a full Drive or a lapsed grant from a lesson whose
// recording did not reach it. Plain functions: the card shows them, the tests check them.

const GIB = 1024 ** 3;
// One two-hour lesson's recording, from the first real lessons (Room2: 2 hours, 180 MB, 2026-12-03).
// A rough guide only: a lesson with cameras on and a moving screen makes a bigger file.
export const LESSON_BYTES = 200 * 1024 ** 2;
// Below this much free space the card warns (about 25 such lessons); below SPACE_LOW_BYTES (about 5) it
// says the Drive is nearly full.
export const SPACE_WARN_BYTES = 5 * GIB;
export const SPACE_LOW_BYTES = 1 * GIB;
// The grant lasts 7 days while Google's app is in testing: the card warns in its last 2 days.
export const EXPIRY_WARN_MS = 48 * 60 * 60 * 1000;

export type Level = "ok" | "warn" | "low";
export type Words = { level: Level; text: string };

// Google counts its storage in units of 1024³ bytes and calls them GB, as its own pages do.
const gb = (bytes: number) => (Math.max(0, bytes) / GIB).toFixed(1);

export function spaceWords(space: { limit: number | null; usage: number } | null | undefined): Words | null {
  if (!space) return null;
  if (space.limit == null) return { level: "ok", text: "這個 Google 帳號的儲存空間沒有固定上限。" };
  const free = space.limit - space.usage;
  const lessons = Math.max(0, Math.floor(free / LESSON_BYTES));
  const whole = "（這是整個 Google 帳號的空間，Gmail 和 Google 相簿也算在內）";
  const guide = `以一堂 2 小時的課約 200 MB 估算，大約還能存 ${lessons} 堂`;
  const after = "空間不夠時，新的錄影會先留在 Zoom 雲端；清出空間後，網站會自動再存。";
  if (free < SPACE_LOW_BYTES) {
    return { level: "low", text: `Google 雲端硬碟快滿了：只剩 ${gb(free)} GB${whole}，${guide}。請盡快清出空間，或把舊的錄影移到別處。${after}` };
  }
  if (free < SPACE_WARN_BYTES) {
    return { level: "warn", text: `Google 雲端硬碟只剩 ${gb(free)} GB${whole}，${guide}。請找時間清出空間，或把舊的錄影移到別處。${after}` };
  }
  return { level: "ok", text: `Google 雲端硬碟還有 ${gb(free)} GB 可用${whole}，${guide}。` };
}

export function expiryWords(refreshExpiresAt: string | null | undefined, now: number, when: (iso: string) => string): Words | null {
  if (!refreshExpiresAt) return null;
  const at = Date.parse(refreshExpiresAt);
  if (!Number.isFinite(at)) return null;
  const left = at - now;
  if (left <= 0) {
    return { level: "low", text: `Google 的授權已經在 ${when(refreshExpiresAt)} 到期：新的錄影存不進 Google 雲端硬碟（會先留在 Zoom 雲端）。請馬上按「重新連接」，並選同一個 Google 帳號。` };
  }
  if (left <= EXPIRY_WARN_MS) {
    const hours = Math.max(1, Math.floor(left / (60 * 60 * 1000)));
    return { level: "warn", text: `Google 的授權再過大約 ${hours} 小時就到期（${when(refreshExpiresAt)}）。請在那之前按「重新連接」，並選同一個 Google 帳號；到期後新的錄影會存不進 Google 雲端硬碟。` };
  }
  return null;
}
