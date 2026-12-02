"use client";

import { useCallback, useEffect, useState } from "react";

import { expiryWords, spaceWords, type Words } from "./drive-words";

// 2026-11-29 (「老師本人授權」): where the fixed rooms' recordings go. The owner connects her own
// Google account here; the site makes the folder 「iHear 線上教室錄影」 in that account's My Drive
// and files every recording into it (2026-12-01: the same account connecting again keeps that
// folder, also after she moved it into another folder of hers). Shown only where the site keeps its own Drive grant
// (CLASSROOM_DRIVE_GRANT=site; otherwise the API answers 404 and nothing is shown).

type DriveCheck = {
  token: "ok" | "refused" | "unreachable";
  folder: "ok" | "missing" | "unknown";
  sharing: "private" | "people" | "blocked" | "unknown";
  problems: string[];
  sharedWith: number;
  space?: { limit: number | null; usage: number } | null;
};
type DriveView = {
  state: "none" | "connected" | "removed";
  account: string | null;
  folderName: string | null;
  folderUrl: string | null;
  grantedAt: string | null;
  refreshExpiresAt: string | null;
  readable: boolean;
  check?: DriveCheck;
};

// How Google's return went (?drive=…, set by the sign-in route).
const RETURNS: Record<string, string> = {
  connected: "已連接 Google Drive。之後的錄影會自動放進下面的資料夾。",
  denied: "沒有完成授權（在 Google 的頁面按了取消，或沒有勾選 Google 雲端硬碟那一項）。請再按一次「連接 Google Drive」。",
  not_owner: "沒有完成連接：請先用擁有者的帳號登入本網站，再按一次「連接 Google Drive」。",
  not_configured: "這個網站還不能連接 Google Drive（網站的設定還沒完成）。",
  exchange: "Google 沒有完成授權，請再按一次「連接 Google Drive」。",
  no_refresh_token: "Google 沒有給長期授權，請再按一次「連接 Google Drive」。",
  scope: "Google 給的權限和網站要求的不同，這次授權已經取消。請再試一次，只同意 Google 雲端硬碟那一項。",
  folder: "已經授權，但沒能在 Google 雲端硬碟建立或讀取錄影資料夾，請再按一次「連接 Google Drive」。",
  store: "已經授權，但網站沒能保存，請再按一次「連接 Google Drive」。",
};

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("zh-TW", { hour12: false }) : "");

// A warning in yellow, a problem in red, anything else as a plain line (2026-12-03).
function Notice({ words, mark }: { words: Words | null; mark: string }) {
  if (!words) return null;
  const props = { [`data-drive-${mark}`]: words.level };
  if (words.level === "ok") return <p {...props}>{words.text}</p>;
  return <p role="alert" className={words.level === "warn" ? "admin-alert warning" : "admin-alert"} {...props}>{words.text}</p>;
}

// While the page stays open: the time the warnings count from moves every minute, and Google is
// asked again every 10 minutes (the space left changes as recordings are filed).
const CLOCK_MS = 60_000;
const RECHECK_MS = 10 * 60_000;

function checkWords(check: DriveCheck) {
  if (check.token === "refused") return { problem: true, text: "Google 的授權已經失效（到期或被取消）。錄影會先留在 Zoom 雲端，請按「重新連接」。" };
  if (check.token === "unreachable") return { problem: false, text: "現在連不到 Google，等一下再按「重新檢查」。" };
  if (check.folder === "missing") return { problem: true, text: "錄影資料夾不見了（可能被移到垃圾桶）。請按「重新連接」，網站會建立新的資料夾。" };
  if (check.folder === "unknown" || check.sharing === "unknown") return { problem: false, text: "沒能讀到資料夾的狀態，等一下再按「重新檢查」。" };
  if (check.sharing === "blocked") return { problem: true, text: "這個資料夾設成「知道連結的任何人」或整個網域都能開啟，錄影不會放進去。請在 Google 雲端硬碟把資料夾的「一般存取權」改成「限制」，再按「重新檢查」。" };
  if (check.sharing === "people") return { problem: false, text: `資料夾也分享給 ${check.sharedWith} 位（他們看得到錄影）。只想自己看的話，請在 Google 雲端硬碟移除分享。` };
  return { problem: false, text: "授權有效；資料夾只有您看得到。" };
}

export function DriveCard() {
  const [view, setView] = useState<DriveView | null>(null);
  const [off, setOff] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [returned, setReturned] = useState("");
  const [now, setNow] = useState(() => Date.now());

  const read = useCallback(async (check: boolean) => {
    try {
      const response = await fetch(`/api/admin/classrooms/drive${check ? "?check=1" : ""}`, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
      if (response.status === 404) { setOff(true); return; }
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data?.drive) { setProblem("沒能讀到 Google Drive 的連接狀態，請重新整理頁面。"); return; }
      setProblem("");
      setView(data.drive);
    } catch {
      setProblem("沒能讀到 Google Drive 的連接狀態，請重新整理頁面。");
    }
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const value = params.get("drive");
    if (value) {
      setReturned(RETURNS[value] ?? "沒有完成連接，請再按一次「連接 Google Drive」。");
      params.delete("drive");
      const rest = params.toString();
      window.history.replaceState(null, "", `${window.location.pathname}${rest ? `?${rest}` : ""}`);
    }
    void read(true);
  }, [read]);

  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now()), CLOCK_MS);
    const recheck = setInterval(() => void read(true), RECHECK_MS);
    return () => { clearInterval(clock); clearInterval(recheck); };
  }, [read]);

  async function post(action: "connect" | "disconnect") {
    setBusy(true);
    setProblem("");
    try {
      const response = await fetch("/api/admin/classrooms/drive", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }), signal: AbortSignal.timeout(20_000) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data?.ok) {
        setProblem(data?.code === "NOT_CONFIGURED" ? RETURNS.not_configured : "沒有完成，請再試一次。");
        setBusy(false);
        return;
      }
      if (action === "connect" && typeof data.url === "string") {
        window.location.assign(data.url);
        return;
      }
      setReturned(data.revoked === false ? "已經中斷連接（Google 那邊沒有確認取消授權：可以到 Google 帳戶的「第三方存取權」自行移除）。" : "已經中斷連接。");
      if (data.drive) setView(data.drive);
    } catch {
      setProblem("沒有完成，請再試一次。");
    }
    setBusy(false);
  }

  if (off) return null;
  const connected = view?.state === "connected";
  const words = connected && view?.check ? checkWords(view.check) : null;
  return (
    <article className="admin-card" data-drive-card data-drive-state={view ? (connected && !view.readable ? "unreadable" : view.state) : "loading"}>
      <h2>錄影存放位置（Google 雲端硬碟）</h2>
      {returned && <p role="status" data-drive-returned>{returned}</p>}
      {problem && <p role="alert" className="admin-error">{problem}</p>}
      {!view ? <p>載入中…</p> : connected ? (
        <>
          <p data-drive-account>已連接的 Google 帳號：{view.account ?? "（沒有讀到帳號名稱）"}</p>
          <p data-drive-folder>
            資料夾：{view.folderName}
            {view.folderUrl && <>　<a href={view.folderUrl} target="_blank" rel="noopener noreferrer">在 Google 雲端硬碟打開</a></>}
          </p>
          <p>連接時間：{when(view.grantedAt)}</p>
          {view.refreshExpiresAt && <p data-drive-expires>這次授權到 {when(view.refreshExpiresAt)} 為止（Google 的應用程式還在「測試」狀態時，授權只有 7 天）。到期前請按「重新連接」，並選同一個 Google 帳號：錄影會繼續放進同一個資料夾（把它搬進別的資料夾也一樣）。</p>}
          <Notice words={expiryWords(view.refreshExpiresAt, now, (iso) => when(iso))} mark="expiry" />
          {!view.readable && <p role="alert" className="admin-error">網站讀不到保存的授權，請按「重新連接」。</p>}
          {words && <p role={words.problem ? "alert" : "status"} className={words.problem ? "admin-error" : undefined} data-drive-check={view.check?.sharing}>{words.text}</p>}
          <Notice words={view.check?.token === "ok" ? spaceWords(view.check.space) : null} mark="space" />
          <p className="admin-toolbar">
            <button type="button" className="admin-button secondary" disabled={busy} onClick={() => void read(true)}>重新檢查</button>
            <button type="button" className="admin-button secondary" disabled={busy} onClick={() => void post("connect")}>重新連接</button>
            <button type="button" className="admin-button danger" disabled={busy} onClick={() => { if (window.confirm("中斷之後，新的錄影不會再放進 Google 雲端硬碟（會先留在 Zoom 雲端）；已經放進去的錄影不會刪除。確定要中斷嗎？")) void post("disconnect"); }}>中斷連接</button>
          </p>
        </>
      ) : (
        <>
          <p data-drive-none>{view.state === "removed" ? "已經中斷連接。" : "還沒有連接。"}錄影會先留在 Zoom 雲端，連接之後自動放進 Google 雲端硬碟。</p>
          <p>按下按鈕會到 Google 的頁面：請選擇要存放錄影的 Google 帳號，並同意「查看、編輯、建立及刪除這個應用程式使用的特定 Google 雲端硬碟檔案」這一項（網站只看得到它自己建立的檔案）。網站會在那個帳號的「我的雲端硬碟」建立資料夾「iHear 線上教室錄影」（這個帳號之前連接過的話，沿用原本的資料夾），錄影都放在裡面；除非您自己分享，只有您看得到。</p>
          <p className="admin-toolbar"><button type="button" className="admin-button primary" disabled={busy} onClick={() => void post("connect")}>連接 Google Drive</button></p>
        </>
      )}
    </article>
  );
}
