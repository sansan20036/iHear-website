"use client";

import { useEffect, useState } from "react";

import {
  SHORT_LINKS_LIMITS,
  SHORT_LINK_KINDS,
  ShortLinksValidationError,
  parseShortLinksConfig,
  type ShortLinkEntry,
  type ShortLinkItem,
  type ShortLinkKind,
  type ShortLinkMode,
  type ShortLinksConfig,
} from "../../../lib/short-links-types";
import { adminFetch, displayError } from "../admin-api";
import { useAdmin } from "../admin-context";

type Published = { config: ShortLinksConfig; recordVersion: number };
type EntryDraft = Omit<ShortLinkEntry, "links">;
type Form =
  | { type: "entry"; draft: EntryDraft; isNew: boolean; originalSlug: string }
  | { type: "link"; entryId: string; draft: ShortLinkItem; isNew: boolean; originalSlug: string };
type Problem = { field: string; code: string };

const copy = {
  zhHant: {
    title: "短網址與連結集合",
    intro: "用 ihearus.org/名稱 分享表單、線上作業、影片等連結。第一層可以「直接轉址」到一個網址，或顯示「連結集合頁面」；第二層 ihearus.org/名稱/子名稱 會直接前往各自的網址。儲存後幾秒內生效。",
    rules: "名稱只能用小寫英文、數字和連字號（-），不能和網站既有的頁面同名。目標網址必須以 https:// 開頭。",
    add: "新增短網址", noEntries: "目前沒有短網址。按「新增短網址」開始建立。",
    modes: { redirect: "直接轉址", collection: "連結集合頁面" } as Record<ShortLinkMode, string>,
    modeHelp: { redirect: "訪客打開後直接前往目標網址。", collection: "訪客會看到一個頁面，列出已啟用且勾選「顯示在連結集合頁面」的子連結。" } as Record<ShortLinkMode, string>,
    off: "已停用", hidden: "不在集合頁列出", edit: "修改", remove: "刪除", open: "開啟", copyUrl: "複製網址", copied: "已複製網址。",
    addLink: "新增子連結", children: (count: number) => `子連結（${count}）`, noLinks: "還沒有子連結。", up: "上移", down: "下移",
    confirmEntry: (name: string) => `確定要刪除 ${name} 和它的所有子連結嗎？刪除後這些網址會立即失效。`,
    confirmLink: (name: string) => `確定要刪除 ${name} 嗎？刪除後這個網址會立即失效。`,
    confirmDelete: "確定刪除", cancel: "取消",
    newEntry: "新增短網址", editEntry: "修改短網址", newLink: "新增子連結", editLink: "修改子連結",
    slug: "名稱", slugHelp: "小寫英文、數字、連字號", mode: "開啟方式", target: "目標網址", targetHelp: "完整網址，例如 https://…",
    entryTitle: "標題", entryTitleHelp: "連結集合頁面必填，會顯示在頁面最上方", description: "說明（可不填）",
    linkTitle: "連結名稱", kind: "類型", linkDescription: "簡短說明（可不填）",
    enabled: "啟用（取消勾選後，這個網址會失效）", listed: "顯示在連結集合頁面（不勾選時網址仍可使用，只是不列出）",
    renamed: "改名後，舊的網址會立即失效。", address: "網址：",
    kinds: { form: "表單", homework: "作業", video: "影片", document: "文件", other: "其他" } as Record<ShortLinkKind, string>,
    save: "儲存", saving: "儲存中…", saved: "已儲存，幾秒內生效。", deleted: "已刪除。", moved: "已調整順序。",
    loading: "正在載入短網址…", unavailable: "短網址暫時無法載入，請稍後重新整理。",
    notInstalled: "短網址功能尚未在這個資料庫啟用（需要先套用資料庫變更）。在那之前，/reflection 仍以內建設定運作。",
    conflict: "其他管理員剛更新了短網址。你的草稿仍在畫面上；請按「重新載入」後再儲存。", reload: "重新載入",
    signin: "登入已過期，請在新分頁重新登入後再儲存。", forbidden: "這個帳號目前沒有管理權限。",
    counter: (count: number, max: number) => `${count}/${max} 字`, elsewhere: (name: string) => `${name}：`,
    problems: {
      required: "此欄位不能空白。", too_long: "內容太長。", single_line: "請保持一行，不要換行。", unsupported: "含有無法儲存的字元。",
      invalid_slug: "只能用小寫英文、數字和連字號，開頭和結尾不能是連字號。", reserved: "這個名稱是網站既有的頁面，請換一個。",
      duplicate_slug: "這個名稱已經有人使用。", invalid_target: "請輸入以 https:// 開頭的完整網址。", not_https: "只能使用 https:// 開頭的網址。",
      credentials: "網址不能包含帳號或密碼。", not_public_host: "請使用公開網站的網址（網域名稱，不能是 IP 位址或內部名稱）。",
      loop: "這個網址會繞回自己，形成循環轉址。", too_many_hops: "這個網址連續經過太多個短網址。", too_many: "數量已達上限。",
      too_large: "內容太多，請刪減後再儲存。", other: "請檢查這個欄位。",
    } as Record<string, string>,
  },
  zhHans: {
    title: "短网址与链接集合",
    intro: "用 ihearus.org/名称 分享表单、在线作业、视频等链接。第一层可以“直接转址”到一个网址，或显示“链接集合页面”；第二层 ihearus.org/名称/子名称 会直接前往各自的网址。保存后几秒内生效。",
    rules: "名称只能用小写英文、数字和连字号（-），不能和网站既有的页面同名。目标网址必须以 https:// 开头。",
    add: "新增短网址", noEntries: "目前没有短网址。按“新增短网址”开始建立。",
    modes: { redirect: "直接转址", collection: "链接集合页面" } as Record<ShortLinkMode, string>,
    modeHelp: { redirect: "访客打开后直接前往目标网址。", collection: "访客会看到一个页面，列出已启用且勾选“显示在链接集合页面”的子链接。" } as Record<ShortLinkMode, string>,
    off: "已停用", hidden: "不在集合页列出", edit: "修改", remove: "删除", open: "打开", copyUrl: "复制网址", copied: "已复制网址。",
    addLink: "新增子链接", children: (count: number) => `子链接（${count}）`, noLinks: "还没有子链接。", up: "上移", down: "下移",
    confirmEntry: (name: string) => `确定要删除 ${name} 和它的所有子链接吗？删除后这些网址会立即失效。`,
    confirmLink: (name: string) => `确定要删除 ${name} 吗？删除后这个网址会立即失效。`,
    confirmDelete: "确定删除", cancel: "取消",
    newEntry: "新增短网址", editEntry: "修改短网址", newLink: "新增子链接", editLink: "修改子链接",
    slug: "名称", slugHelp: "小写英文、数字、连字号", mode: "打开方式", target: "目标网址", targetHelp: "完整网址，例如 https://…",
    entryTitle: "标题", entryTitleHelp: "链接集合页面必填，会显示在页面最上方", description: "说明（可不填）",
    linkTitle: "链接名称", kind: "类型", linkDescription: "简短说明（可不填）",
    enabled: "启用（取消勾选后，这个网址会失效）", listed: "显示在链接集合页面（不勾选时网址仍可使用，只是不列出）",
    renamed: "改名后，旧的网址会立即失效。", address: "网址：",
    kinds: { form: "表单", homework: "作业", video: "视频", document: "文件", other: "其他" } as Record<ShortLinkKind, string>,
    save: "保存", saving: "保存中…", saved: "已保存，几秒内生效。", deleted: "已删除。", moved: "已调整顺序。",
    loading: "正在加载短网址…", unavailable: "短网址暂时无法加载，请稍后刷新。",
    notInstalled: "短网址功能尚未在这个数据库启用（需要先套用数据库变更）。在那之前，/reflection 仍以内置设定运作。",
    conflict: "其他管理员刚更新了短网址。你的草稿仍在画面上；请按“重新加载”后再保存。", reload: "重新加载",
    signin: "登录已过期，请在新标签页重新登录后再保存。", forbidden: "这个账号目前没有管理权限。",
    counter: (count: number, max: number) => `${count}/${max} 字`, elsewhere: (name: string) => `${name}：`,
    problems: {
      required: "此栏位不能空白。", too_long: "内容太长。", single_line: "请保持一行，不要换行。", unsupported: "含有无法保存的字符。",
      invalid_slug: "只能用小写英文、数字和连字号，开头和结尾不能是连字号。", reserved: "这个名称是网站既有的页面，请换一个。",
      duplicate_slug: "这个名称已经有人使用。", invalid_target: "请输入以 https:// 开头的完整网址。", not_https: "只能使用 https:// 开头的网址。",
      credentials: "网址不能包含账号或密码。", not_public_host: "请使用公开网站的网址（域名，不能是 IP 地址或内部名称）。",
      loop: "这个网址会绕回自己，形成循环转址。", too_many_hops: "这个网址连续经过太多个短网址。", too_many: "数量已达上限。",
      too_large: "内容太多，请删减后再保存。", other: "请检查这个栏位。",
    } as Record<string, string>,
  },
  en: {
    title: "Short links and link pages",
    intro: "Share forms, online assignments, videos and other links as ihearus.org/name. A first-level name either forwards straight to one address or shows a page of links; a second-level ihearus.org/name/link forwards to its own address. Changes apply within a few seconds of saving.",
    rules: "Names use lowercase letters, digits and hyphens (-) and cannot be the name of a page of the site. Every address must start with https://.",
    add: "Add short link", noEntries: "No short links yet. Choose “Add short link” to create one.",
    modes: { redirect: "Forward directly", collection: "Page of links" } as Record<ShortLinkMode, string>,
    modeHelp: { redirect: "Visitors go straight to the address.", collection: "Visitors see a page listing the links below that are enabled and shown on the page." } as Record<ShortLinkMode, string>,
    off: "Off", hidden: "Not on the page", edit: "Edit", remove: "Delete", open: "Open", copyUrl: "Copy address", copied: "Address copied.",
    addLink: "Add link", children: (count: number) => `Links (${count})`, noLinks: "No links yet.", up: "Move up", down: "Move down",
    confirmEntry: (name: string) => `Delete ${name} and all of its links? These addresses stop working at once.`,
    confirmLink: (name: string) => `Delete ${name}? The address stops working at once.`,
    confirmDelete: "Delete", cancel: "Cancel",
    newEntry: "Add short link", editEntry: "Edit short link", newLink: "Add link", editLink: "Edit link",
    slug: "Name", slugHelp: "lowercase letters, digits, hyphens", mode: "Opens as", target: "Address", targetHelp: "A full address, such as https://…",
    entryTitle: "Heading", entryTitleHelp: "Required for a page of links; shown at the top", description: "Description (optional)",
    linkTitle: "Link name", kind: "Type", linkDescription: "Short note (optional)",
    enabled: "On (when off, the address stops working)", listed: "Show on the page of links (when not shown, the address still works)",
    renamed: "After a rename, the old address stops working at once.", address: "Address: ",
    kinds: { form: "Form", homework: "Assignment", video: "Video", document: "Document", other: "Other" } as Record<ShortLinkKind, string>,
    save: "Save", saving: "Saving…", saved: "Saved. It applies within a few seconds.", deleted: "Deleted.", moved: "Order changed.",
    loading: "Loading the short links…", unavailable: "The short links are temporarily unavailable. Refresh later.",
    notInstalled: "Short links are not set up in this database yet (the database change must be applied first). Until then, /reflection keeps working from the built-in setting.",
    conflict: "Another administrator just updated the short links. Your draft is still here; choose “Reload” and save again.", reload: "Reload",
    signin: "Your sign-in expired. Sign in again in a new tab, then save.", forbidden: "This account has no administrator access.",
    counter: (count: number, max: number) => `${count}/${max} characters`, elsewhere: (name: string) => `${name}: `,
    problems: {
      required: "This field is required.", too_long: "This is too long.", single_line: "Keep this on one line.", unsupported: "Remove unsupported characters.",
      invalid_slug: "Use lowercase letters, digits and hyphens, not starting or ending with a hyphen.", reserved: "This name belongs to a page of the site. Choose another.",
      duplicate_slug: "This name is already used.", invalid_target: "Enter a full address starting with https://.", not_https: "Only https:// addresses can be used.",
      credentials: "The address must not contain a user name or password.", not_public_host: "Use an address on the public internet (a domain name, not an IP address or a local name).",
      loop: "This address leads back to itself: a redirect loop.", too_many_hops: "This address passes through too many short links.", too_many: "The limit is reached.",
      too_large: "There is too much to save. Remove some first.", other: "Check this field.",
    } as Record<string, string>,
  },
};

const newEntry = (): EntryDraft => ({ id: crypto.randomUUID(), slug: "", mode: "redirect", target: "", title: "", description: "", enabled: true });
const toEntryDraft = ({ id, slug, mode, target, title, description, enabled }: ShortLinkEntry): EntryDraft => ({ id, slug, mode, target, title, description, enabled });
const newLink = (): ShortLinkItem => ({ id: crypto.randomUUID(), slug: "", title: "", kind: "form", target: "", description: "", enabled: true, listed: true });
// The address as people will type it: ihearus.org/<name>, without the www. the browser shows.
function siteHost() {
  return typeof window === "undefined" ? "ihearus.org" : window.location.host.replace(/^www\./, "");
}

export default function ShortLinksAdminPage() {
  const { locale, setDirty, setSubmitting } = useAdmin();
  const text = copy[locale];
  const [published, setPublished] = useState<Published | null>(null);
  const [loadError, setLoadError] = useState("");
  const [form, setForm] = useState<Form | null>(null);
  const [original, setOriginal] = useState("");
  const [problem, setProblem] = useState<Problem | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string; reload?: boolean } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    setLoadError("");
    try { setPublished(await adminFetch<Published>("/api/short-links")); }
    catch (error) {
      const details = error as { status?: number; code?: string };
      setLoadError(details.code === "SHORT_LINKS_NOT_INSTALLED" ? text.notInstalled : details.status === 401 ? text.signin : details.status === 403 ? text.forbidden : text.unavailable);
    }
  }
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const dirty = Boolean(form && JSON.stringify(form.draft) !== original);
  useEffect(() => { setDirty("short-links-form", dirty); return () => setDirty("short-links-form", false); }, [dirty, setDirty]);

  const entries = published?.config.entries ?? [];
  const host = siteHost();
  const address = (...names: string[]) => `${host}/${names.join("/")}`;

  function openForm(next: Form) { setForm(next); setOriginal(JSON.stringify(next.draft)); setProblem(null); setMessage(null); setConfirming(null); }
  function closeForm() { setForm(null); setOriginal(""); setProblem(null); }

  /** Where a validation error points: the open form's own field, or the name of another entry or link. */
  function placeProblem(error: ShortLinksValidationError, next: ShortLinkEntry[]) {
    const match = /^entries\.(\d+)(?:\.links\.(\d+))?(?:\.(\w+))?/.exec(error.field);
    const item = match ? next[Number(match[1])] : undefined;
    const child = item && match?.[2] !== undefined ? item.links[Number(match[2])] : undefined;
    const ownId = form?.draft.id;
    const field = match?.[3] ?? "";
    const problemText = text.problems[error.code] ?? text.problems.other;
    if ((child && child.id === ownId) || (!child && item && item.id === ownId)) {
      setProblem({ field, code: error.code });
      setMessage({ kind: "error", text: problemText });
    } else {
      const name = item ? (child ? address(item.slug, child.slug) : address(item.slug)) : "";
      setMessage({ kind: "error", text: `${name ? text.elsewhere(name) : ""}${problemText}` });
    }
  }

  async function save(next: ShortLinkEntry[], done: string) {
    if (!published || busy) return false;
    let config: ShortLinksConfig;
    try { config = parseShortLinksConfig({ ...published.config, entries: next }, { forSave: true, siteHosts: [window.location.host] }); }
    catch (error) {
      if (error instanceof ShortLinksValidationError) placeProblem(error, next);
      return false;
    }
    setBusy(true); setSubmitting(true); setMessage(null);
    try {
      const saved = await adminFetch<Published>("/api/short-links", { method: "POST", body: JSON.stringify({ config, expectedVersion: published.recordVersion }) });
      setPublished({ config: saved.config, recordVersion: saved.recordVersion });
      setMessage({ kind: "success", text: done });
      return true;
    } catch (error) {
      const details = error as { status?: number; code?: string };
      setMessage({
        kind: "error", reload: details.status === 409,
        text: details.status === 409 ? text.conflict : details.status === 401 ? text.signin : details.status === 403 ? text.forbidden
          : details.code === "SHORT_LINKS_NOT_INSTALLED" ? text.notInstalled : displayError(error, locale),
      });
      return false;
    } finally { setBusy(false); setSubmitting(false); }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!form || !published) return;
    setProblem(null);
    let next: ShortLinkEntry[];
    if (form.type === "entry") {
      const existing = entries.find(item => item.id === form.draft.id);
      const item: ShortLinkEntry = { ...form.draft, slug: form.draft.slug.trim().toLowerCase(), links: existing?.links ?? [] };
      next = existing ? entries.map(current => current.id === item.id ? item : current) : [...entries, item];
    } else {
      const child: ShortLinkItem = { ...form.draft, slug: form.draft.slug.trim().toLowerCase() };
      next = entries.map(current => current.id !== form.entryId ? current : {
        ...current,
        links: current.links.some(link => link.id === child.id) ? current.links.map(link => link.id === child.id ? child : link) : [...current.links, child],
      });
    }
    if (await save(next, text.saved)) closeForm();
  }

  async function removeEntry(id: string) {
    if (await save(entries.filter(item => item.id !== id), text.deleted)) {
      setConfirming(null);
      if (form?.type === "entry" ? form.draft.id === id : form?.entryId === id) closeForm();
    }
  }

  async function removeLink(entryId: string, linkId: string) {
    const next = entries.map(item => item.id !== entryId ? item : { ...item, links: item.links.filter(link => link.id !== linkId) });
    if (await save(next, text.deleted)) {
      setConfirming(null);
      if (form?.draft.id === linkId) closeForm();
    }
  }

  async function moveLink(entryId: string, index: number, step: -1 | 1) {
    const next = entries.map(item => {
      if (item.id !== entryId) return item;
      const links = [...item.links];
      const [moved] = links.splice(index, 1);
      links.splice(index + step, 0, moved);
      return { ...item, links };
    });
    await save(next, text.moved);
  }

  async function copyAddress(names: string[]) {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/${names.join("/")}`);
      setMessage({ kind: "success", text: text.copied });
    } catch { setMessage({ kind: "error", text: `${text.address}${window.location.origin}/${names.join("/")}` }); }
  }

  // Editing a field clears the previous problem; the next save checks again.
  const editEntry = (patch: Partial<EntryDraft>) => {
    if (form?.type === "entry") setForm({ ...form, draft: { ...form.draft, ...patch } });
    setProblem(null);
  };
  const editLink = (patch: Partial<ShortLinkItem>) => {
    if (form?.type === "link") setForm({ ...form, draft: { ...form.draft, ...patch } });
    setProblem(null);
  };
  const invalid = (name: string) => problem?.field === name ? "true" : undefined;
  const problemText = (name: string) => invalid(name) && problem ? text.problems[problem.code] ?? text.problems.other : "";
  const fieldProblem = (name: string) => problemText(name) && <small className="admin-calendar-problem" role="alert">{problemText(name)}</small>;
  const parentOf = (entryId: string) => entries.find(item => item.id === entryId);

  const entryForm = (current: Extract<Form, { type: "entry" }>) => (
    <form className="admin-panel admin-calendar-form admin-links-form" onSubmit={event => void submit(event)} noValidate data-short-links-form="entry">
      <h2>{current.isNew ? text.newEntry : text.editEntry}</h2>
      <div className="admin-form-grid">
        <label className="admin-field">
          <span>{text.slug} <small>{text.slugHelp}</small></span>
          <span className="admin-links-prefixed"><span aria-hidden="true">{host}/</span>
            <input name="slug" value={current.draft.slug} maxLength={SHORT_LINKS_LIMITS.slug} required autoCapitalize="none" autoCorrect="off" spellCheck={false}
              aria-invalid={invalid("slug")} onChange={event => editEntry({ slug: event.target.value.toLowerCase() })} /></span>
          {fieldProblem("slug")}
          {!current.isNew && current.draft.slug.trim().toLowerCase() !== current.originalSlug && <small className="admin-links-warning">{text.renamed}</small>}
        </label>
        <fieldset className="admin-field admin-links-modes">
          <legend>{text.mode}</legend>
          {(["redirect", "collection"] as const).map(mode => (
            <label key={mode} className="admin-checkbox">
              <input type="radio" name="mode" value={mode} checked={current.draft.mode === mode} onChange={() => editEntry({ mode })} />
              <span>{text.modes[mode]}<small>{text.modeHelp[mode]}</small></span>
            </label>
          ))}
        </fieldset>
        {current.draft.mode === "redirect" && (
          <label className="admin-field admin-calendar-wide">
            <span>{text.target} <small>{text.targetHelp}</small></span>
            <input type="url" name="target" inputMode="url" value={current.draft.target} maxLength={SHORT_LINKS_LIMITS.target} required
              aria-invalid={invalid("target")} onChange={event => editEntry({ target: event.target.value })} />
            {fieldProblem("target")}
          </label>
        )}
        <label className="admin-field admin-calendar-wide">
          <span>{text.entryTitle} <small>{text.entryTitleHelp} · {text.counter([...current.draft.title].length, SHORT_LINKS_LIMITS.title)}</small></span>
          <input name="title" value={current.draft.title} maxLength={SHORT_LINKS_LIMITS.title} required={current.draft.mode === "collection"}
            aria-invalid={invalid("title")} onChange={event => editEntry({ title: event.target.value })} />
          {fieldProblem("title")}
        </label>
        {current.draft.mode === "collection" && (
          <label className="admin-field admin-calendar-wide">
            <span>{text.description} <small>{text.counter([...current.draft.description].length, SHORT_LINKS_LIMITS.description)}</small></span>
            <textarea name="description" rows={3} value={current.draft.description} maxLength={SHORT_LINKS_LIMITS.description}
              aria-invalid={invalid("description")} onChange={event => editEntry({ description: event.target.value })} />
            {fieldProblem("description")}
          </label>
        )}
        <label className="admin-checkbox admin-calendar-wide">
          <input type="checkbox" name="enabled" checked={current.draft.enabled} onChange={event => editEntry({ enabled: event.target.checked })} />
          <span>{text.enabled}</span>
        </label>
      </div>
      <div className="admin-actions">
        <button type="submit" className="admin-button primary" disabled={busy}>{busy ? text.saving : text.save}</button>
        <button type="button" className="admin-button secondary" disabled={busy} onClick={closeForm}>{text.cancel}</button>
      </div>
    </form>
  );

  const linkForm = (current: Extract<Form, { type: "link" }>) => {
    const parent = parentOf(current.entryId);
    return (
      <form className="admin-panel admin-calendar-form admin-links-form" onSubmit={event => void submit(event)} noValidate data-short-links-form="link">
        <h2>{current.isNew ? text.newLink : text.editLink}</h2>
        <div className="admin-form-grid">
          <label className="admin-field">
            <span>{text.slug} <small>{text.slugHelp}</small></span>
            <span className="admin-links-prefixed"><span aria-hidden="true">{host}/{parent?.slug}/</span>
              <input name="slug" value={current.draft.slug} maxLength={SHORT_LINKS_LIMITS.slug} required autoCapitalize="none" autoCorrect="off" spellCheck={false}
                aria-invalid={invalid("slug")} onChange={event => editLink({ slug: event.target.value.toLowerCase() })} /></span>
            {fieldProblem("slug")}
            {!current.isNew && current.draft.slug.trim().toLowerCase() !== current.originalSlug && <small className="admin-links-warning">{text.renamed}</small>}
          </label>
          <label className="admin-field">
            <span>{text.kind}</span>
            <select className="admin-select" name="kind" value={current.draft.kind} onChange={event => editLink({ kind: event.target.value as ShortLinkKind })}>
              {SHORT_LINK_KINDS.map(kind => <option key={kind} value={kind}>{text.kinds[kind]}</option>)}
            </select>
          </label>
          <label className="admin-field admin-calendar-wide">
            <span>{text.linkTitle} <small>{text.counter([...current.draft.title].length, SHORT_LINKS_LIMITS.title)}</small></span>
            <input name="title" value={current.draft.title} maxLength={SHORT_LINKS_LIMITS.title} required aria-invalid={invalid("title")} onChange={event => editLink({ title: event.target.value })} />
            {fieldProblem("title")}
          </label>
          <label className="admin-field admin-calendar-wide">
            <span>{text.target} <small>{text.targetHelp}</small></span>
            <input type="url" name="target" inputMode="url" value={current.draft.target} maxLength={SHORT_LINKS_LIMITS.target} required
              aria-invalid={invalid("target")} onChange={event => editLink({ target: event.target.value })} />
            {fieldProblem("target")}
          </label>
          <label className="admin-field admin-calendar-wide">
            <span>{text.linkDescription} <small>{text.counter([...current.draft.description].length, SHORT_LINKS_LIMITS.linkDescription)}</small></span>
            <input name="description" value={current.draft.description} maxLength={SHORT_LINKS_LIMITS.linkDescription} aria-invalid={invalid("description")} onChange={event => editLink({ description: event.target.value })} />
            {fieldProblem("description")}
          </label>
          <label className="admin-checkbox admin-calendar-wide">
            <input type="checkbox" name="enabled" checked={current.draft.enabled} onChange={event => editLink({ enabled: event.target.checked })} />
            <span>{text.enabled}</span>
          </label>
          <label className="admin-checkbox admin-calendar-wide">
            <input type="checkbox" name="listed" checked={current.draft.listed} onChange={event => editLink({ listed: event.target.checked })} />
            <span>{text.listed}</span>
          </label>
        </div>
        <div className="admin-actions">
          <button type="submit" className="admin-button primary" disabled={busy}>{busy ? text.saving : text.save}</button>
          <button type="button" className="admin-button secondary" disabled={busy} onClick={closeForm}>{text.cancel}</button>
        </div>
      </form>
    );
  };

  const confirmBox = (key: string, question: string, action: () => void) => confirming === key && (
    <div className="admin-calendar-confirm" role="group" aria-label={text.remove}>
      <p>{question}</p>
      <div className="admin-actions">
        <button type="button" className="admin-button danger" disabled={busy} onClick={action}>{busy ? text.saving : text.confirmDelete}</button>
        <button type="button" className="admin-button secondary" disabled={busy} onClick={() => setConfirming(null)}>{text.cancel}</button>
      </div>
    </div>
  );

  const entryCard = (item: ShortLinkEntry) => (
    <article className="admin-card admin-links-entry" key={item.id} data-short-link-entry={item.slug} data-enabled={item.enabled ? "true" : "false"}>
      <div className="admin-links-head">
        <a className="admin-links-address" href={`/${item.slug}`} target="_blank" rel="noopener noreferrer">{address(item.slug)}</a>
        <span className="admin-links-badge">{text.modes[item.mode]}</span>
        {!item.enabled && <span className="admin-links-badge off">{text.off}</span>}
      </div>
      {item.title && <h3>{item.title}</h3>}
      {item.mode === "redirect" && <p className="admin-links-target">→ <span>{item.target}</span></p>}
      {item.mode === "collection" && item.description && <p className="admin-calendar-description">{item.description}</p>}
      {confirmBox(`entry:${item.id}`, text.confirmEntry(address(item.slug)), () => void removeEntry(item.id)) || (
        <div className="admin-actions">
          <button type="button" className="admin-button secondary" disabled={busy} onClick={() => openForm({ type: "entry", draft: toEntryDraft(item), isNew: false, originalSlug: item.slug })}>{text.edit}</button>
          <button type="button" className="admin-button secondary" disabled={busy} onClick={() => void copyAddress([item.slug])}>{text.copyUrl}</button>
          <button type="button" className="admin-button secondary" disabled={busy} onClick={() => { setConfirming(`entry:${item.id}`); setMessage(null); }}>{text.remove}</button>
        </div>
      )}
      <div className="admin-links-children">
        <h4>{text.children(item.links.length)}</h4>
        {item.links.length === 0 ? <p className="admin-muted">{text.noLinks}</p> : (
          <ul>
            {item.links.map((child, index) => (
              <li key={child.id} data-short-link-child={child.slug} data-enabled={child.enabled ? "true" : "false"}>
                <div className="admin-links-head">
                  <a className="admin-links-address" href={`/${item.slug}/${child.slug}`} target="_blank" rel="noopener noreferrer">{address(item.slug, child.slug)}</a>
                  <span className="admin-links-badge">{text.kinds[child.kind]}</span>
                  {!child.enabled && <span className="admin-links-badge off">{text.off}</span>}
                  {child.enabled && !child.listed && item.mode === "collection" && <span className="admin-links-badge muted">{text.hidden}</span>}
                </div>
                <strong>{child.title}</strong>{child.description && <span className="admin-muted"> · {child.description}</span>}
                <p className="admin-links-target">→ <span>{child.target}</span></p>
                {confirmBox(`link:${child.id}`, text.confirmLink(address(item.slug, child.slug)), () => void removeLink(item.id, child.id)) || (
                  <div className="admin-actions">
                    <button type="button" className="admin-button secondary" disabled={busy} onClick={() => openForm({ type: "link", entryId: item.id, draft: { ...child }, isNew: false, originalSlug: child.slug })}>{text.edit}</button>
                    <button type="button" className="admin-button secondary" disabled={busy} onClick={() => void copyAddress([item.slug, child.slug])}>{text.copyUrl}</button>
                    <button type="button" className="admin-button secondary" disabled={busy || index === 0} onClick={() => void moveLink(item.id, index, -1)}>{text.up}</button>
                    <button type="button" className="admin-button secondary" disabled={busy || index === item.links.length - 1} onClick={() => void moveLink(item.id, index, 1)}>{text.down}</button>
                    <button type="button" className="admin-button secondary" disabled={busy} onClick={() => { setConfirming(`link:${child.id}`); setMessage(null); }}>{text.remove}</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        <button type="button" className="admin-button secondary" disabled={busy || Boolean(form)} onClick={() => openForm({ type: "link", entryId: item.id, draft: newLink(), isNew: true, originalSlug: "" })}>{text.addLink}</button>
      </div>
    </article>
  );

  return (
    <section className="admin-page admin-links">
      <header className="admin-page-head">
        <div><h1>{text.title}</h1><p>{text.intro}</p><p className="admin-calendar-zone">{text.rules}</p></div>
        <div className="admin-actions">
          <button type="button" className="admin-button primary" disabled={!published || busy || Boolean(form)} onClick={() => openForm({ type: "entry", draft: newEntry(), isNew: true, originalSlug: "" })}>{text.add}</button>
        </div>
      </header>
      {message && (
        <div className={`admin-alert${message.kind === "success" ? " success" : ""}`} role={message.kind === "success" ? "status" : "alert"}>
          {message.text}
          {message.reload && <> <button type="button" className="admin-button secondary" onClick={() => void load().then(() => setMessage(null))}>{text.reload}</button></>}
        </div>
      )}
      {loadError && <p className="admin-alert" role="alert">{loadError}</p>}
      {!published && !loadError && <p className="admin-muted">{text.loading}</p>}
      {form?.type === "entry" && entryForm(form)}
      {form?.type === "link" && linkForm(form)}
      {published && (entries.length === 0 ? <p className="admin-empty">{text.noEntries}</p> : (
        <div className="admin-calendar-list admin-links-list">{entries.map(entryCard)}</div>
      ))}
    </section>
  );
}
