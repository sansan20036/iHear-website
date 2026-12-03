"use client";

import { useCallback, useEffect, useState } from "react";

import { useAdmin } from "../../admin-context";
import { DRIVE_COPY, LOCALE_TAG, expiryWords, spaceWords, type DriveCopy, type Words } from "./drive-words";

// 2026-11-29 (「老師本人授權」): where the fixed rooms' recordings go. The owner connects her own
// Google account here; the site makes the folder 「iHear 線上教室錄影」 in that account's My Drive
// and files every recording into it (2026-12-01: the same account connecting again keeps that
// folder, also after she moved it into another folder of hers). Shown only where the site keeps its own Drive grant
// (CLASSROOM_DRIVE_GRANT=site; otherwise the API answers 404 and nothing is shown).
// 2026-12-03: in the admin's language (drive-words.ts holds the words).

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

function checkWords(check: DriveCheck, copy: DriveCopy) {
  if (check.token === "refused") return { problem: true, text: copy.check.refused };
  if (check.token === "unreachable") return { problem: false, text: copy.check.unreachable };
  if (check.folder === "missing") return { problem: true, text: copy.check.folderMissing };
  if (check.folder === "unknown" || check.sharing === "unknown") return { problem: false, text: copy.check.unknown };
  if (check.sharing === "blocked") return { problem: true, text: copy.check.blocked };
  if (check.sharing === "people") return { problem: false, text: copy.check.people(check.sharedWith) };
  return { problem: false, text: copy.check.ok };
}

// What the page last heard, kept as a key so a change of language says it again in the new one.
type Said = { key: string; revoked?: boolean } | null;

export function DriveCard() {
  const { locale } = useAdmin();
  const copy = DRIVE_COPY[locale];
  const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(LOCALE_TAG[locale], { hour12: false }) : "");
  const [view, setView] = useState<DriveView | null>(null);
  const [off, setOff] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<"" | "read" | "notDone" | "notConfigured">("");
  const [returned, setReturned] = useState<Said>(null);
  const [now, setNow] = useState(() => Date.now());

  const read = useCallback(async (check: boolean) => {
    try {
      const response = await fetch(`/api/admin/classrooms/drive${check ? "?check=1" : ""}`, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
      if (response.status === 404) { setOff(true); return; }
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data?.drive) { setProblem("read"); return; }
      setProblem("");
      setView(data.drive);
    } catch {
      setProblem("read");
    }
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const value = params.get("drive");
    if (value) {
      setReturned({ key: `return:${value}` });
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
        setProblem(data?.code === "NOT_CONFIGURED" ? "notConfigured" : "notDone");
        setBusy(false);
        return;
      }
      if (action === "connect" && typeof data.url === "string") {
        window.location.assign(data.url);
        return;
      }
      setReturned({ key: "disconnected", revoked: data.revoked !== false });
      if (data.drive) setView(data.drive);
    } catch {
      setProblem("notDone");
    }
    setBusy(false);
  }

  if (off) return null;
  // ?drive=… is only ever one of the sign-in route's words; anything else is said as "not connected".
  const back = returned?.key.slice("return:".length) ?? "";
  const said = !returned ? ""
    : returned.key === "disconnected" ? (returned.revoked ? copy.disconnected : copy.disconnectedUnconfirmed)
      : Object.prototype.hasOwnProperty.call(copy.returns, back) ? copy.returns[back] : copy.returnedOther;
  const problemText = problem === "read" ? copy.readFailed : problem === "notConfigured" ? copy.returns.not_configured : problem === "notDone" ? copy.notDone : "";
  const connected = view?.state === "connected";
  const words = connected && view?.check ? checkWords(view.check, copy) : null;
  return (
    <article className="admin-card" data-drive-card data-drive-state={view ? (connected && !view.readable ? "unreadable" : view.state) : "loading"}>
      <h2>{copy.title}</h2>
      {said && <p role="status" data-drive-returned>{said}</p>}
      {problemText && <p role="alert" className="admin-error">{problemText}</p>}
      {!view ? <p>{copy.loading}</p> : connected ? (
        <>
          <p data-drive-account>{copy.account(view.account)}</p>
          <p data-drive-folder>
            {copy.folder}{view.folderName}
            {view.folderUrl && <>{copy.gap}<a href={view.folderUrl} target="_blank" rel="noopener noreferrer">{copy.openFolder}</a></>}
          </p>
          <p>{copy.grantedAt(when(view.grantedAt))}</p>
          {view.refreshExpiresAt && <p data-drive-expires>{copy.expires(when(view.refreshExpiresAt))}</p>}
          <Notice words={expiryWords(view.refreshExpiresAt, now, (iso) => when(iso), locale)} mark="expiry" />
          {!view.readable && <p role="alert" className="admin-error">{copy.unreadable}</p>}
          {words && <p role={words.problem ? "alert" : "status"} className={words.problem ? "admin-error" : undefined} data-drive-check={view.check?.sharing}>{words.text}</p>}
          <Notice words={view.check?.token === "ok" ? spaceWords(view.check.space, locale) : null} mark="space" />
          <p className="admin-toolbar">
            <button type="button" className="admin-button secondary" disabled={busy} onClick={() => void read(true)}>{copy.recheck}</button>
            <button type="button" className="admin-button secondary" disabled={busy} onClick={() => void post("connect")}>{copy.reconnect}</button>
            <button type="button" className="admin-button danger" disabled={busy} onClick={() => { if (window.confirm(copy.disconnectConfirm)) void post("disconnect"); }}>{copy.disconnect}</button>
          </p>
        </>
      ) : (
        <>
          <p data-drive-none>{copy.none(view.state === "removed")}</p>
          <p>{copy.howToConnect}</p>
          <p className="admin-toolbar"><button type="button" className="admin-button primary" disabled={busy} onClick={() => void post("connect")}>{copy.connect}</button></p>
        </>
      )}
    </article>
  );
}
