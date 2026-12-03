import type { AdminLocale } from "../../admin-context";

// 2026-12-03 (the user: 「不然錄影失敗或是無法上傳到 Google Drive 就不太好了」): what the owners' Drive
// card says ahead of time, so nobody first learns of a full Drive or a lapsed grant from a lesson whose
// recording did not reach it. Plain functions: the card shows them, the tests check them.
//
// 2026-12-03 (the user: 「選英文(EN)，還是顯示中文」): everything the card says, in the admin's three
// languages. Traditional Chinese is the source; the Simplified block is made from it by
// scripts/sync-simplified-copy.mjs (tests/classroom-rooms-copy.test.mjs fails when they drift apart).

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

// The language tag each admin language formats its times with.
export const LOCALE_TAG: Record<AdminLocale, string> = { en: "en-US", zhHant: "zh-TW", zhHans: "zh-CN" };
// The folder's name as the site makes it in Google Drive (lib/classroom-drive-grant.ts DRIVE_FOLDER_NAME),
// the same in every language: it is kept out of the words below so the Simplified block keeps it as it is.
export const FOLDER_NAME = "iHear 線上教室錄影";

// <zhHant>
const zhHant = {
  title: "錄影存放位置（Google 雲端硬碟）",
  loading: "載入中…",
  // How Google's return went (?drive=…, set by the sign-in route).
  returns: {
    connected: "已連接 Google Drive。之後的錄影會自動放進下面的資料夾。",
    denied: "沒有完成授權（在 Google 的頁面按了取消，或沒有勾選 Google 雲端硬碟那一項）。請再按一次「連接 Google Drive」。",
    not_owner: "沒有完成連接：請先用擁有者的帳號登入本網站，再按一次「連接 Google Drive」。",
    not_configured: "這個網站還不能連接 Google Drive（網站的設定還沒完成）。",
    exchange: "Google 沒有完成授權，請再按一次「連接 Google Drive」。",
    no_refresh_token: "Google 沒有給長期授權，請再按一次「連接 Google Drive」。",
    scope: "Google 給的權限和網站要求的不同，這次授權已經取消。請再試一次，只同意 Google 雲端硬碟那一項。",
    folder: "已經授權，但沒能在 Google 雲端硬碟建立或讀取錄影資料夾，請再按一次「連接 Google Drive」。",
    store: "已經授權，但網站沒能保存，請再按一次「連接 Google Drive」。",
  } as Record<string, string>,
  returnedOther: "沒有完成連接，請再按一次「連接 Google Drive」。",
  readFailed: "沒能讀到 Google Drive 的連接狀態，請重新整理頁面。",
  notDone: "沒有完成，請再試一次。",
  disconnected: "已經中斷連接。",
  disconnectedUnconfirmed: "已經中斷連接（Google 那邊沒有確認取消授權：可以到 Google 帳戶的「第三方存取權」自行移除）。",
  check: {
    refused: "Google 的授權已經失效（到期或被取消）。錄影會先留在 Zoom 雲端，請按「重新連接」。",
    unreachable: "現在連不到 Google，等一下再按「重新檢查」。",
    folderMissing: "錄影資料夾不見了（可能被移到垃圾桶）。請按「重新連接」，網站會建立新的資料夾。",
    unknown: "沒能讀到資料夾的狀態，等一下再按「重新檢查」。",
    blocked: "這個資料夾設成「知道連結的任何人」或整個網域都能開啟，錄影不會放進去。請在 Google 雲端硬碟把資料夾的「一般存取權」改成「限制」，再按「重新檢查」。",
    people: (count: number) => `資料夾也分享給 ${count} 位（他們看得到錄影）。只想自己看的話，請在 Google 雲端硬碟移除分享。`,
    ok: "授權有效；資料夾只有您看得到。",
  },
  account: (name: string | null) => `已連接的 Google 帳號：${name ?? "（沒有讀到帳號名稱）"}`,
  folder: "資料夾：",
  gap: "　",
  openFolder: "在 Google 雲端硬碟打開",
  grantedAt: (when: string) => `連接時間：${when}`,
  expires: (when: string) => `這次授權到 ${when} 為止（Google 的應用程式還在「測試」狀態時，授權只有 7 天）。到期前請按「重新連接」，並選同一個 Google 帳號：錄影會繼續放進同一個資料夾（把它搬進別的資料夾也一樣）。`,
  unreadable: "網站讀不到保存的授權，請按「重新連接」。",
  recheck: "重新檢查",
  reconnect: "重新連接",
  disconnect: "中斷連接",
  disconnectConfirm: "中斷之後，新的錄影不會再放進 Google 雲端硬碟（會先留在 Zoom 雲端）；已經放進去的錄影不會刪除。確定要中斷嗎？",
  none: (removed: boolean) => `${removed ? "已經中斷連接。" : "還沒有連接。"}錄影會先留在 Zoom 雲端，連接之後自動放進 Google 雲端硬碟。`,
  howToConnect: `按下按鈕會到 Google 的頁面：請選擇要存放錄影的 Google 帳號，並同意「查看、編輯、建立及刪除這個應用程式使用的特定 Google 雲端硬碟檔案」這一項（網站只看得到它自己建立的檔案）。網站會在那個帳號的「我的雲端硬碟」建立資料夾「${FOLDER_NAME}」（這個帳號之前連接過的話，沿用原本的資料夾），錄影都放在裡面；除非您自己分享，只有您看得到。`,
  connect: "連接 Google Drive",
  space: {
    unlimited: "這個 Google 帳號的儲存空間沒有固定上限。",
    ok: (gb: string, lessons: number) => `Google 雲端硬碟還有 ${gb} GB 可用（這是整個 Google 帳號的空間，Gmail 和 Google 相簿也算在內），以一堂 2 小時的課約 200 MB 估算，大約還能存 ${lessons} 堂。`,
    warn: (gb: string, lessons: number) => `Google 雲端硬碟只剩 ${gb} GB（這是整個 Google 帳號的空間，Gmail 和 Google 相簿也算在內），以一堂 2 小時的課約 200 MB 估算，大約還能存 ${lessons} 堂。請找時間清出空間，或把舊的錄影移到別處。空間不夠時，新的錄影會先留在 Zoom 雲端；清出空間後，網站會自動再存。`,
    low: (gb: string, lessons: number) => `Google 雲端硬碟快滿了：只剩 ${gb} GB（這是整個 Google 帳號的空間，Gmail 和 Google 相簿也算在內），以一堂 2 小時的課約 200 MB 估算，大約還能存 ${lessons} 堂。請盡快清出空間，或把舊的錄影移到別處。空間不夠時，新的錄影會先留在 Zoom 雲端；清出空間後，網站會自動再存。`,
  },
  expiry: {
    ended: (when: string) => `Google 的授權已經在 ${when} 到期：新的錄影存不進 Google 雲端硬碟（會先留在 Zoom 雲端）。請馬上按「重新連接」，並選同一個 Google 帳號。`,
    soon: (hours: number, when: string) => `Google 的授權再過大約 ${hours} 小時就到期（${when}）。請在那之前按「重新連接」，並選同一個 Google 帳號；到期後新的錄影會存不進 Google 雲端硬碟。`,
  },
};
// </zhHant>

export type DriveCopy = typeof zhHant;

const en: DriveCopy = {
  title: "Where recordings are kept (Google Drive)",
  loading: "Loading…",
  returns: {
    connected: "Google Drive is connected. Recordings from now on go into the folder below by themselves.",
    denied: "The permission was not given (Cancel was pressed on Google's page, or the Google Drive item was not ticked). Please press “Connect Google Drive” again.",
    not_owner: "Not connected: please sign in to this site with an owner's account first, then press “Connect Google Drive” again.",
    not_configured: "This site cannot connect to Google Drive yet (its settings are not complete).",
    exchange: "Google did not complete the permission. Please press “Connect Google Drive” again.",
    no_refresh_token: "Google did not give a lasting permission. Please press “Connect Google Drive” again.",
    scope: "Google gave other permissions than the site asks for, so this permission was cancelled. Please try again and agree only to the Google Drive item.",
    folder: "Permission was given, but the recordings folder could not be made or read in Google Drive. Please press “Connect Google Drive” again.",
    store: "Permission was given, but the site could not save it. Please press “Connect Google Drive” again.",
  },
  returnedOther: "Not connected. Please press “Connect Google Drive” again.",
  readFailed: "Could not read the Google Drive connection. Please reload the page.",
  notDone: "That did not go through. Please try again.",
  disconnected: "Disconnected.",
  disconnectedUnconfirmed: "Disconnected (Google did not confirm that the permission was removed: you can remove it yourself under “Third-party apps & services” in your Google Account).",
  check: {
    refused: "Google's permission is no longer valid (it ended or was removed). Recordings stay in the Zoom cloud for now; please press “Reconnect”.",
    unreachable: "Google cannot be reached right now. Press “Check again” in a little while.",
    folderMissing: "The recordings folder is gone (it may have been moved to the trash). Press “Reconnect” and the site will make a new folder.",
    unknown: "Could not read the folder's state. Press “Check again” in a little while.",
    blocked: "This folder can be opened by anyone with the link (or by a whole domain), so recordings are not put into it. In Google Drive, set the folder's “General access” to “Restricted”, then press “Check again”.",
    people: (count) => `The folder is also shared with ${count} ${count === 1 ? "person" : "people"} (they can see the recordings). If only you should see them, remove the sharing in Google Drive.`,
    ok: "The permission is valid; only you can see the folder.",
  },
  account: (name) => `Connected Google account: ${name ?? "(the account name could not be read)"}`,
  folder: "Folder: ",
  gap: " ",
  openFolder: "Open in Google Drive",
  grantedAt: (when) => `Connected on: ${when}`,
  expires: (when) => `This permission lasts until ${when} (while Google's app is still in “Testing”, a permission lasts only 7 days). Before then, press “Reconnect” and choose the same Google account: recordings keep going into the same folder (also after you move it into another folder).`,
  unreadable: "The site cannot read the saved permission. Please press “Reconnect”.",
  recheck: "Check again",
  reconnect: "Reconnect",
  disconnect: "Disconnect",
  disconnectConfirm: "After disconnecting, new recordings no longer go into Google Drive (they stay in the Zoom cloud for now); recordings already there are not deleted. Disconnect?",
  none: (removed) => `${removed ? "Disconnected." : "Not connected yet."} Recordings stay in the Zoom cloud for now and go into Google Drive by themselves once it is connected.`,
  howToConnect: `The button takes you to Google's page: choose the Google account that should keep the recordings, and agree to “See, edit, create, and delete only the specific Google Drive files you use with this app” (the site sees only the files it made itself). The site makes the folder “${FOLDER_NAME}” in that account's “My Drive” (if this account was connected before, it keeps the folder it had), and every recording goes in it; only you can see it unless you share it.`,
  connect: "Connect Google Drive",
  space: {
    unlimited: "This Google account's storage has no fixed limit.",
    ok: (gb, lessons) => `Google Drive has ${gb} GB free (this is the whole Google account's storage: Gmail and Google Photos count too); at about 200 MB per 2-hour lesson, that is room for about ${lessons} more lesson(s).`,
    warn: (gb, lessons) => `Only ${gb} GB left on Google Drive (this is the whole Google account's storage: Gmail and Google Photos count too); at about 200 MB per 2-hour lesson, that is room for about ${lessons} more lesson(s). Please free up some space when you can, or move old recordings elsewhere. When space runs out, new recordings stay in the Zoom cloud for now; once there is space again, the site files them by itself.`,
    low: (gb, lessons) => `Google Drive is nearly full: only ${gb} GB left (this is the whole Google account's storage: Gmail and Google Photos count too); at about 200 MB per 2-hour lesson, that is room for about ${lessons} more lesson(s). Please free up space soon, or move old recordings elsewhere. When space runs out, new recordings stay in the Zoom cloud for now; once there is space again, the site files them by itself.`,
  },
  expiry: {
    ended: (when) => `Google's permission ended on ${when}: new recordings cannot go into Google Drive (they stay in the Zoom cloud for now). Press “Reconnect” now and choose the same Google account.`,
    soon: (hours, when) => `Google's permission ends in about ${hours} hour(s) (${when}). Press “Reconnect” before then and choose the same Google account; after it ends, new recordings cannot go into Google Drive.`,
  },
};

// <zhHans> made from the Traditional block above by scripts/sync-simplified-copy.mjs: do not edit by hand.
const zhHans: typeof zhHant = {
  title: "录像存放位置（Google 云端硬盘）",
  loading: "加载中…",
  // How Google's return went (?drive=…, set by the sign-in route).
  returns: {
    connected: "已连接 Google Drive。之后的录像会自动放进下面的文件夹。",
    denied: "没有完成授权（在 Google 的页面按了取消，或没有勾选 Google 云端硬盘那一项）。请再按一次「连接 Google Drive」。",
    not_owner: "没有完成连接：请先用拥有者的帐号登录本网站，再按一次「连接 Google Drive」。",
    not_configured: "这个网站还不能连接 Google Drive（网站的设置还没完成）。",
    exchange: "Google 没有完成授权，请再按一次「连接 Google Drive」。",
    no_refresh_token: "Google 没有给长期授权，请再按一次「连接 Google Drive」。",
    scope: "Google 给的权限和网站要求的不同，这次授权已经取消。请再试一次，只同意 Google 云端硬盘那一项。",
    folder: "已经授权，但没能在 Google 云端硬盘创建或读取录像文件夹，请再按一次「连接 Google Drive」。",
    store: "已经授权，但网站没能保存，请再按一次「连接 Google Drive」。",
  } as Record<string, string>,
  returnedOther: "没有完成连接，请再按一次「连接 Google Drive」。",
  readFailed: "没能读到 Google Drive 的连接状态，请刷新页面。",
  notDone: "没有完成，请再试一次。",
  disconnected: "已经中断连接。",
  disconnectedUnconfirmed: "已经中断连接（Google 那边没有确认取消授权：可以到 Google 帐户的「第三方访问权」自行移除）。",
  check: {
    refused: "Google 的授权已经失效（到期或被取消）。录像会先留在 Zoom 云端，请按「重新连接」。",
    unreachable: "现在连不到 Google，等一下再按「重新检查」。",
    folderMissing: "录像文件夹不见了（可能被移到垃圾桶）。请按「重新连接」，网站会创建新的文件夹。",
    unknown: "没能读到文件夹的状态，等一下再按「重新检查」。",
    blocked: "这个文件夹设成「知道链接的任何人」或整个网域都能打开，录像不会放进去。请在 Google 云端硬盘把文件夹的「一般访问权」改成「限制」，再按「重新检查」。",
    people: (count: number) => `文件夹也分享给 ${count} 位（他们看得到录像）。只想自己看的话，请在 Google 云端硬盘移除分享。`,
    ok: "授权有效；文件夹只有您看得到。",
  },
  account: (name: string | null) => `已连接的 Google 帐号：${name ?? "（没有读到帐号名称）"}`,
  folder: "文件夹：",
  gap: "　",
  openFolder: "在 Google 云端硬盘打开",
  grantedAt: (when: string) => `连接时间：${when}`,
  expires: (when: string) => `这次授权到 ${when} 为止（Google 的应用程序还在「测试」状态时，授权只有 7 天）。到期前请按「重新连接」，并选同一个 Google 帐号：录像会继续放进同一个文件夹（把它搬进别的文件夹也一样）。`,
  unreadable: "网站读不到保存的授权，请按「重新连接」。",
  recheck: "重新检查",
  reconnect: "重新连接",
  disconnect: "中断连接",
  disconnectConfirm: "中断之后，新的录像不会再放进 Google 云端硬盘（会先留在 Zoom 云端）；已经放进去的录像不会删除。确定要中断吗？",
  none: (removed: boolean) => `${removed ? "已经中断连接。" : "还没有连接。"}录像会先留在 Zoom 云端，连接之后自动放进 Google 云端硬盘。`,
  howToConnect: `按下按钮会到 Google 的页面：请选择要存放录像的 Google 帐号，并同意「查看、编辑、创建及删除这个应用程序使用的特定 Google 云端硬盘文件」这一项（网站只看得到它自己创建的文件）。网站会在那个帐号的「我的云端硬盘」创建文件夹「${FOLDER_NAME}」（这个帐号之前连接过的话，沿用原本的文件夹），录像都放在里面；除非您自己分享，只有您看得到。`,
  connect: "连接 Google Drive",
  space: {
    unlimited: "这个 Google 帐号的保存空间没有固定上限。",
    ok: (gb: string, lessons: number) => `Google 云端硬盘还有 ${gb} GB 可用（这是整个 Google 帐号的空间，Gmail 和 Google 相册也算在内），以一堂 2 小时的课约 200 MB 估算，大约还能存 ${lessons} 堂。`,
    warn: (gb: string, lessons: number) => `Google 云端硬盘只剩 ${gb} GB（这是整个 Google 帐号的空间，Gmail 和 Google 相册也算在内），以一堂 2 小时的课约 200 MB 估算，大约还能存 ${lessons} 堂。请找时间清出空间，或把旧的录像移到别处。空间不够时，新的录像会先留在 Zoom 云端；清出空间后，网站会自动再存。`,
    low: (gb: string, lessons: number) => `Google 云端硬盘快满了：只剩 ${gb} GB（这是整个 Google 帐号的空间，Gmail 和 Google 相册也算在内），以一堂 2 小时的课约 200 MB 估算，大约还能存 ${lessons} 堂。请尽快清出空间，或把旧的录像移到别处。空间不够时，新的录像会先留在 Zoom 云端；清出空间后，网站会自动再存。`,
  },
  expiry: {
    ended: (when: string) => `Google 的授权已经在 ${when} 到期：新的录像存不进 Google 云端硬盘（会先留在 Zoom 云端）。请马上按「重新连接」，并选同一个 Google 帐号。`,
    soon: (hours: number, when: string) => `Google 的授权再过大约 ${hours} 小时就到期（${when}）。请在那之前按「重新连接」，并选同一个 Google 帐号；到期后新的录像会存不进 Google 云端硬盘。`,
  },
};
// </zhHans>

export const DRIVE_COPY: Record<AdminLocale, DriveCopy> = { en, zhHant, zhHans };

// Google counts its storage in units of 1024³ bytes and calls them GB, as its own pages do.
const gb = (bytes: number) => (Math.max(0, bytes) / GIB).toFixed(1);

export function spaceWords(space: { limit: number | null; usage: number } | null | undefined, locale: AdminLocale = "zhHant"): Words | null {
  if (!space) return null;
  const words = DRIVE_COPY[locale].space;
  if (space.limit == null) return { level: "ok", text: words.unlimited };
  const free = space.limit - space.usage;
  const lessons = Math.max(0, Math.floor(free / LESSON_BYTES));
  if (free < SPACE_LOW_BYTES) return { level: "low", text: words.low(gb(free), lessons) };
  if (free < SPACE_WARN_BYTES) return { level: "warn", text: words.warn(gb(free), lessons) };
  return { level: "ok", text: words.ok(gb(free), lessons) };
}

export function expiryWords(refreshExpiresAt: string | null | undefined, now: number, when: (iso: string) => string, locale: AdminLocale = "zhHant"): Words | null {
  if (!refreshExpiresAt) return null;
  const at = Date.parse(refreshExpiresAt);
  if (!Number.isFinite(at)) return null;
  const words = DRIVE_COPY[locale].expiry;
  const left = at - now;
  if (left <= 0) return { level: "low", text: words.ended(when(refreshExpiresAt)) };
  if (left <= EXPIRY_WARN_MS) {
    const hours = Math.max(1, Math.floor(left / (60 * 60 * 1000)));
    return { level: "warn", text: words.soon(hours, when(refreshExpiresAt)) };
  }
  return null;
}
