"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { AdminProvider, useAdmin, type AdminLocale } from "./admin-context";

const copy = {
  en: { title: "iHear Admin", overview: "Overview", content: "Website content", team: "Team", impact: "Impact", media: "Media galleries", resources: "Resources", trash: "Trash", admins: "Administrators", publicSite: "View public site", signOut: "Sign out", owner: "Owner", editor: "Editor", menu: "Open menu" },
  zhHant: { title: "iHear 管理後台", overview: "總覽", content: "網站內容", team: "團隊名冊", impact: "成果資料", media: "媒體展示", resources: "資源管理", trash: "回收區", admins: "管理員", publicSite: "查看公開網站", signOut: "登出", owner: "擁有者", editor: "編輯者", menu: "開啟選單" },
  zhHans: { title: "iHear 管理后台", overview: "总览", content: "网站内容", team: "团队名册", impact: "成果数据", media: "媒体展示", resources: "资源管理", trash: "回收区", admins: "管理员", publicSite: "查看公开网站", signOut: "登出", owner: "拥有者", editor: "编辑者", menu: "打开菜单" },
};

function ShellContent({ children }: { children: React.ReactNode }) {
  const { locale, principal, navigate, changeLocale, submitting } = useAdmin();
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const [embedded, setEmbedded] = useState(false);
  useEffect(() => {
    setEmbedded(['/admin/media', '/admin/academy'].includes(pathname) && window.parent !== window && new URLSearchParams(window.location.search).get('embed') === '1');
  }, [pathname]);
  // When the menu scrolls, bring the current page's entry into view. Only the menu itself scrolls.
  const menu = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = menu.current, active = nav?.querySelector<HTMLElement>("button.active");
    if (!nav || !active) return;
    const area = nav.getBoundingClientRect(), item = active.getBoundingClientRect();
    if (item.top < area.top) nav.scrollTop -= area.top - item.top;
    else if (item.bottom > area.bottom) nav.scrollTop += item.bottom - area.bottom;
  }, [pathname]);
  const text = copy[locale];
  // Academy course pages are English and Traditional Chinese only, so this label has no Simplified form.
  const academy = locale === "en" ? "Academy course pages" : "Academy 課程頁";
  const calendar = locale === "en" ? "Homepage calendar" : locale === "zhHans" ? "首页行事历" : "首頁行事曆";
  // The classroom overview is owner-only and, like the Academy pages, has no Simplified form.
  // The label must not contain 總覽, which names the overview link above.
  const classrooms = locale === "en" ? "Classrooms" : "線上教室";
  // 2026-11-29 (the user: the fixed rooms' page could not be found; no link led to it): the fixed
  // rooms' own page, owner-only like the overview. Its label must not contain 線上教室.
  const rooms = locale === "en" ? "Fixed rooms" : "固定教室";
  // 2026-12-10: short links (ihearus.org/<name>) and their pages of links; all administrators, like the calendar.
  const shortLinks = locale === "en" ? "Short links" : locale === "zhHans" ? "短网址" : "短網址";
  const links = [
    ["/admin", text.overview, "⌂"], ["/admin/content", text.content, "✎"], ["/admin/academy", academy, "$"], ["/admin/calendar", calendar, "📅"], ["/admin/links", shortLinks, "🔗"], ["/admin/team", text.team, "👥"],
    ["/admin/impact", text.impact, "▥"], ["/admin/media", text.media, "▧"], ["/admin/resources", text.resources, "☷"], ["/admin/trash", text.trash, "♲"],
    ...(principal.role === "owner" ? [["/admin/classrooms", classrooms, "▶"], ["/admin/classrooms/rooms", rooms, "▣"], ["/admin/admins", text.admins, "⚙"]] : []),
  ];
  const go = (href: string) => { setOpen(false); navigate(href); };
  return (
    <div className={`admin-app${embedded ? ' admin-embedded' : ''}`}>
      <header className="admin-mobile-header">
        <button type="button" className="admin-icon-button" aria-label={text.menu} onClick={() => setOpen(true)}>☰</button>
        <strong>{text.title}</strong>
      </header>
      {open && <button type="button" className="admin-backdrop" aria-label="Close" onClick={() => setOpen(false)} />}
      <aside className={`admin-sidebar ${open ? "is-open" : ""}`}>
        <div className="admin-brand"><span className="admin-brand-mark">iH</span><strong>{text.title}</strong></div>
        <nav ref={menu} aria-label={text.title}>
          {links.map(([href, label, icon]) => (
            <button type="button" key={href} disabled={submitting} onClick={() => go(href)} className={pathname === href ? "active" : ""}>
              <span aria-hidden="true">{icon}</span><span>{label}</span>
            </button>
          ))}
        </nav>
        <div className="admin-sidebar-bottom">
          <div className="admin-languages" aria-label="Language">
            {(["en", "zhHant", "zhHans"] as AdminLocale[]).map((item) => (
              <button type="button" key={item} className={locale === item ? "active" : ""} onClick={() => changeLocale(item)} disabled={submitting}>
                {item === "en" ? "EN" : item === "zhHant" ? "繁" : "简"}
              </button>
            ))}
          </div>
          <div className="admin-identity"><strong>{principal.email}</strong><span>{principal.role === "owner" ? text.owner : text.editor}</span></div>
          <button type="button" className="admin-sidebar-link" onClick={() => go("/")}>{text.publicSite}</button>
          <button type="button" className="admin-sidebar-link" onClick={() => go("/api/auth/signout?callbackUrl=%2F")}>{text.signOut}</button>
        </div>
      </aside>
      <main className="admin-main">{children}</main>
    </div>
  );
}

export function AdminShell({ principal, children }: { principal: { email: string; role: "owner" | "editor" }; children: React.ReactNode }) {
  return <AdminProvider principal={principal}><ShellContent>{children}</ShellContent></AdminProvider>;
}
