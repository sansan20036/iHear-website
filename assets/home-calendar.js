// The event calendar, from the published events at /api/home-calendar:
// - on the homepage ([data-home-calendar]) a compact month with the selected day's or upcoming
//   events, and a link to the full calendar page;
// - on /events ([data-home-calendar-page]) the full calendar with three views of the same events:
//   Monthly (a month grid), Agenda (a list by month) and Pinboard (event cards).
// Times are shown in the calendar's own time zone first (US Eastern). The visitor can choose
// another one, or the device's own; the choice is kept in this browser. Days on the month grid are
// days in the chosen zone. A visitor whose device is in a different zone also sees the converted
// local time. The server sends the instant of every timed event, so this script does no time-zone
// arithmetic of its own. Event text is shown as entered, in every language. Everything is built
// with textContent, never as HTML, and only http(s) links are shown.
(() => {
  "use strict";
  const widget = document.querySelector("[data-home-calendar]");
  const page = document.querySelector("[data-home-calendar-page]");
  if (!widget && !page) return;

  // The calendar's own time zone, until the published calendar names it.
  let defaultZone = "America/New_York";
  // The zones a visitor can choose, besides the device's own ("local").
  const ZONES = ["America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "Asia/Taipei", "Asia/Shanghai"];
  const LOCAL = "local";
  const ZONE_KEY = "ihear-calendar-zone";
  // The homepage lists at most two events, so the calendar stays about as tall as the photo.
  const VISIBLE = 2;
  const VIEWS = ["monthly", "agenda", "pinboard"];
  const VIEW_KEY = "ihear-calendar-view";
  const intlLocales = { en: "en-US", zhHant: "zh-TW", zhHans: "zh-CN" };
  const labels = {
    en: {
      region: "Event calendar", title: "Event calendar", previous: "Previous month", next: "Next month", today: "This month",
      upcoming: "Upcoming", none: "No events yet.", noneUpcoming: "No upcoming events.", noneDay: "No events on this day.",
      noneMonth: "No events this month.", allDay: "All day", local: "Your time", link: "Related link",
      more: count => `Show ${count} more`, fewer: "Show fewer", loading: "Loading the calendar…", error: "The calendar is temporarily unavailable.",
      retry: "Try again", manage: "✎ Manage calendar", all: "See all events →",
      // Each zone: its name in the picker, and the short name shown after a time.
      zone: "Time zone", mine: name => `My time zone: ${name}`,
      zones: { "America/New_York": ["Eastern Time (ET)", "ET"], "America/Chicago": ["Central Time (CT)", "CT"], "America/Denver": ["Mountain Time (MT)", "MT"],
        "America/Los_Angeles": ["Pacific Time (PT)", "PT"], "Asia/Taipei": ["Taipei Time", "Taipei time"], "Asia/Shanghai": ["Beijing Time", "Beijing time"] },
      eventsOn: count => count === 1 ? "1 event" : `${count} events`, views: { monthly: "Monthly", agenda: "Agenda", pinboard: "Pinboard" },
      viewLabel: "Calendar layout", monthEvents: "This month", showPast: "Show past events", hidePast: "Hide past events", past: "Past events",
      intro: "Events and activities from iHear. Choose how to view them.", moreOnDay: count => `+${count} more`,
    },
    zhHant: {
      region: "活動行事曆", title: "活動行事曆", previous: "上個月", next: "下個月", today: "回到本月",
      upcoming: "即將到來", none: "目前沒有活動。", noneUpcoming: "目前沒有即將到來的活動。", noneDay: "這天沒有活動。",
      noneMonth: "這個月沒有活動。", allDay: "全天", local: "你的當地時間", link: "相關連結",
      more: count => `再顯示 ${count} 個`, fewer: "收起", loading: "正在載入行事曆…", error: "行事曆暫時無法載入。",
      retry: "重試", manage: "✎ 管理行事曆", all: "查看所有活動 →",
      zone: "時區", mine: name => `我的當地時間：${name}`,
      zones: { "America/New_York": ["美東時間（ET）", "美東時間"], "America/Chicago": ["美中時間（CT）", "美中時間"], "America/Denver": ["美國山區時間（MT）", "山區時間"],
        "America/Los_Angeles": ["美西時間（PT）", "美西時間"], "Asia/Taipei": ["台北時間", "台北時間"], "Asia/Shanghai": ["北京時間", "北京時間"] },
      eventsOn: count => `${count} 個活動`, views: { monthly: "月曆", agenda: "活動清單", pinboard: "活動卡片" },
      viewLabel: "顯示方式", monthEvents: "本月活動", showPast: "顯示已過去的活動", hidePast: "隱藏已過去的活動", past: "已過去的活動",
      intro: "iHear 的活動與課程資訊。可以選擇不同的顯示方式。", moreOnDay: count => `還有 ${count} 個`,
    },
    zhHans: {
      region: "活动行事历", title: "活动行事历", previous: "上个月", next: "下个月", today: "回到本月",
      upcoming: "即将到来", none: "目前没有活动。", noneUpcoming: "目前没有即将到来的活动。", noneDay: "这天没有活动。",
      noneMonth: "这个月没有活动。", allDay: "全天", local: "你的当地时间", link: "相关链接",
      more: count => `再显示 ${count} 个`, fewer: "收起", loading: "正在加载行事历…", error: "行事历暂时无法加载。",
      retry: "重试", manage: "✎ 管理行事历", all: "查看所有活动 →",
      zone: "时区", mine: name => `我的当地时间：${name}`,
      zones: { "America/New_York": ["美东时间（ET）", "美东时间"], "America/Chicago": ["美中时间（CT）", "美中时间"], "America/Denver": ["美国山区时间（MT）", "山区时间"],
        "America/Los_Angeles": ["美西时间（PT）", "美西时间"], "Asia/Taipei": ["台北时间", "台北时间"], "Asia/Shanghai": ["北京时间", "北京时间"] },
      eventsOn: count => `${count} 个活动`, views: { monthly: "月历", agenda: "活动清单", pinboard: "活动卡片" },
      viewLabel: "显示方式", monthEvents: "本月活动", showPast: "显示已过去的活动", hidePast: "隐藏已过去的活动", past: "已过去的活动",
      intro: "iHear 的活动与课程信息。可以选择不同的显示方式。", moreOnDay: count => `还有 ${count} 个`,
    },
  };

  let locale = localeFromDocument();
  let state = "loading";
  // The events as published, and when each timed one starts and ends.
  let published = [];
  let instants = {};
  // The same events arranged for the chosen time zone, in display order: each with its start, its
  // end and the day (`day`) it falls on there.
  let events = [];
  // "" (the calendar's own zone), "local" (the device's) or one of ZONES.
  let choice = savedChoice();
  let admin = false;

  function localeFromDocument() {
    const lang = (document.documentElement.lang || "").toLowerCase();
    if (lang.startsWith("zh-hans") || lang === "zh-cn") return "zhHans";
    if (lang.startsWith("zh")) return "zhHant";
    return "en";
  }
  const text = () => labels[locale] || labels.en;
  const intl = () => intlLocales[locale] || "en-US";

  // Formatters are reused: one render formats every event several times.
  const formatters = new Map();
  function format(localeName, options, value) {
    const key = `${localeName} ${JSON.stringify(options)}`;
    if (!formatters.has(key)) formatters.set(key, new Intl.DateTimeFormat(localeName, options));
    return formatters.get(key).format(value);
  }
  function usableZone(timeZone) {
    if (typeof timeZone !== "string" || !timeZone) return false;
    try { new Intl.DateTimeFormat("en-US", { timeZone }); return true; } catch { return false; }
  }
  function deviceZone() {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { return ""; }
  }
  const zoneList = () => ZONES.includes(defaultZone) ? ZONES : [defaultZone, ...ZONES];
  function savedChoice() {
    try { const saved = localStorage.getItem(ZONE_KEY); return saved === LOCAL || ZONES.includes(saved) ? saved : ""; } catch { return ""; }
  }
  // The time zone the times are shown in.
  function zone() {
    if (choice === LOCAL) return deviceZone() || defaultZone;
    return choice || defaultZone;
  }
  // The date (YYYY-MM-DD) and the time (HH:MM) of a moment in a time zone.
  const dayIn = (moment, timeZone) => format("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }, moment);
  const clockIn = (moment, timeZone) => format("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }, moment);
  const currentDay = () => dayIn(new Date(), zone());
  function monthOf(date) { const [year, month] = date.split("-").map(Number); return { year, month }; }
  function iso(year, month, day) { return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`; }
  function utcDate(date) { const [year, month, day] = date.split("-").map(Number); return new Date(Date.UTC(year, month - 1, day)); }
  function el(tag, className, content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content !== undefined) node.textContent = content;
    return node;
  }
  function safeLink(url) {
    try { const parsed = new URL(url); return ["https:", "http:"].includes(parsed.protocol) ? parsed.href : ""; } catch { return ""; }
  }
  function sameWallClock(moment, first, second) {
    const options = { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
    return format("en-CA", { ...options, timeZone: first }, moment) === format("en-CA", { ...options, timeZone: second }, moment);
  }
  // The English abbreviation (EST, PDT, GMT+9) reads the same in every language.
  const zoneCode = (timeZone, moment) => new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" }).formatToParts(moment).find(part => part.type === "timeZoneName")?.value || timeZone;
  // A zone's name in the picker ("Eastern Time (ET)") and the short one after a time ("ET"). A
  // zone outside the list (the device's own) gets its name in the language, or its city.
  function zoneName(timeZone) {
    const known = text().zones[timeZone];
    if (known) return known[0];
    try {
      const name = new Intl.DateTimeFormat(intl(), { timeZone, timeZoneName: "longGeneric" }).formatToParts(new Date()).find(part => part.type === "timeZoneName")?.value;
      if (name && !/^(GMT|UTC)/.test(name)) return name;
    } catch { /* a browser without generic names: the city below */ }
    return timeZone.split("/").pop().replace(/_/g, " ");
  }
  const zoneShort = (timeZone, moment) => text().zones[timeZone]?.[1] || zoneCode(timeZone, moment);

  const moment = value => { const date = typeof value === "string" ? new Date(value) : null; return date && !Number.isNaN(date.getTime()) ? date : null; };
  // Arranges the published events for the chosen time zone. An all-day event keeps its own date.
  function arrange() {
    const shown = zone();
    events = published.map(item => {
      const at = Object.prototype.hasOwnProperty.call(instants, item.id) ? instants[item.id] : null;
      const start = moment(at?.start);
      return { ...item, start, end: start ? moment(at?.end) : null, day: start ? dayIn(start, shown) : item.date };
    }).sort((a, b) => a.day.localeCompare(b.day)
      || Number(Boolean(a.start)) - Number(Boolean(b.start))
      || (a.start && b.start ? a.start - b.start : 0)
      || a.title.localeCompare(b.title));
  }
  const dayLabel = date => new Intl.DateTimeFormat(intl(), { timeZone: "UTC", month: "long", day: "numeric", weekday: "short" }).format(utcDate(date));
  const monthLabel = (year, month) => new Intl.DateTimeFormat(intl(), { timeZone: "UTC", year: "numeric", month: "long" }).format(new Date(Date.UTC(year, month - 1, 1)));

  // The time in the chosen zone and, when the device is in a different one, the device's time too.
  function timeLines(item) {
    if (!item.start) return [text().allDay];
    const shown = zone();
    const lines = [`${clockIn(item.start, shown)}${item.end ? `–${clockIn(item.end, shown)}` : ""} ${zoneShort(shown, item.start)}`];
    const device = deviceZone();
    if (device && device !== shown && !sameWallClock(item.start, device, shown)) {
      const startText = format(intl(), { timeZone: device, month: "numeric", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }, item.start);
      const endText = item.end ? format(intl(), { timeZone: device, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }, item.end) : "";
      const range = `${startText}${endText ? `–${endText}` : ""}`;
      const code = zoneCode(device, item.start);
      lines.push(locale === "en" ? `${text().local}: ${range} (${code})` : `${text().local}：${range}（${code}）`);
    }
    return lines;
  }

  // One event as the homepage and the Monthly view list it. The homepage (compact) leaves out the
  // description, which the full calendar page shows.
  function eventItem(item, { compact = false } = {}) {
    const node = el("li", "home-calendar-event");
    node.dataset.calendarEvent = item.id;
    const [time, local] = timeLines(item);
    // Date and time wrap between each other, never inside "台北時間".
    const when = el("p", "home-calendar-event-when");
    when.append(el("span", "", dayLabel(item.day)), el("span", "", ` · ${time}`));
    node.append(when);
    if (local) node.append(el("p", "home-calendar-event-local", local));
    node.append(el("h3", "", item.title));
    if (item.description && !compact) node.append(el("p", "home-calendar-event-description", item.description));
    appendLink(node, item);
    return node;
  }
  function appendLink(node, item) {
    const href = item.link && safeLink(item.link.url);
    if (!href) return;
    const anchor = el("a", "home-calendar-event-link", item.link.label || text().link);
    anchor.href = href; anchor.target = "_blank"; anchor.rel = "noopener noreferrer";
    node.append(anchor);
  }
  function eventList(items, options) {
    const list = el("ul", "home-calendar-events");
    items.forEach(item => list.append(eventItem(item, options)));
    return list;
  }

  function byDate() {
    const map = new Map();
    for (const item of events) map.set(item.day, [...(map.get(item.day) || []), item]);
    return map;
  }

  // The month header with previous/next and "this month"; `view` is the shared month state.
  function monthHead(holder, view, rerender, { heading = true } = {}) {
    const t = text();
    const head = el("div", "home-calendar-head");
    const titles = el("div");
    if (heading) titles.append(el("h2", "home-calendar-title", t.title));
    const month = el("p", "home-calendar-month", monthLabel(view.year, view.month));
    month.setAttribute("aria-live", "polite");
    titles.append(month);
    const nav = el("div", "home-calendar-nav");
    const current = monthOf(currentDay());
    const button = (label, symbol, action, extra) => {
      const node = el("button", extra || "", symbol);
      node.type = "button"; node.setAttribute("aria-label", label);
      if (!extra) node.title = label;
      node.addEventListener("click", action);
      return node;
    };
    const move = delta => {
      const next = new Date(Date.UTC(view.year, view.month - 1 + delta, 1));
      holder.view = { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1 };
      holder.selected = ""; holder.expanded = false;
      rerender();
    };
    nav.append(button(t.previous, "‹", () => move(-1)));
    if (view.year !== current.year || view.month !== current.month) {
      nav.append(button(t.today, t.today, () => { holder.view = current; holder.selected = ""; rerender(); }, "home-calendar-today"));
    }
    nav.append(button(t.next, "›", () => move(1)));
    head.append(titles, nav);
    return head;
  }

  // The month grid. `chips` shows event titles inside the days (the full Monthly view).
  function monthGrid(holder, rerender, { chips = false } = {}) {
    const t = text();
    const today = currentDay();
    const dates = byDate();
    const grid = el("div", `home-calendar-grid${chips ? " has-chips" : ""}`);
    grid.setAttribute("role", "group");
    const weekday = new Intl.DateTimeFormat(intl(), { timeZone: "UTC", weekday: chips ? "short" : "narrow" });
    // 2023-01-01 was a Sunday; weeks start on Sunday.
    for (let index = 0; index < 7; index++) grid.append(el("span", "home-calendar-weekday", weekday.format(new Date(Date.UTC(2023, 0, 1 + index)))));
    const first = new Date(Date.UTC(holder.view.year, holder.view.month - 1, 1));
    const start = new Date(first.getTime() - first.getUTCDay() * 86_400_000);
    const long = new Intl.DateTimeFormat(intl(), { timeZone: "UTC", year: "numeric", month: "long", day: "numeric", weekday: "long" });
    for (let index = 0; index < 42; index++) {
      const day = new Date(start.getTime() + index * 86_400_000);
      const date = iso(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate());
      const items = dates.get(date) || [];
      const cell = el("button", "home-calendar-day");
      cell.type = "button";
      cell.dataset.date = date;
      cell.append(el("span", "home-calendar-day-number", String(day.getUTCDate())));
      if (chips && items.length) {
        const list = el("span", "home-calendar-chips");
        items.slice(0, 2).forEach(item => list.append(el("span", "home-calendar-chip", `${item.start ? `${clockIn(item.start, zone())} ` : ""}${item.title}`)));
        if (items.length > 2) list.append(el("span", "home-calendar-chip more", t.moreOnDay(items.length - 2)));
        cell.append(list);
      }
      if (day.getUTCMonth() + 1 !== holder.view.month) cell.classList.add("is-outside");
      if (date === today) { cell.classList.add("is-today"); cell.setAttribute("aria-current", "date"); }
      if (items.length) cell.classList.add("has-events");
      cell.setAttribute("aria-pressed", String(date === holder.selected));
      cell.setAttribute("aria-label", `${long.format(day)}${items.length ? `, ${t.eventsOn(items.length)}` : ""}`);
      cell.addEventListener("click", () => {
        holder.selected = holder.selected === date ? "" : date;
        holder.expanded = false;
        if (holder.selected && day.getUTCMonth() + 1 !== holder.view.month) holder.view = { year: day.getUTCFullYear(), month: day.getUTCMonth() + 1 };
        rerender(date);
      });
      grid.append(cell);
    }
    return grid;
  }

  function statusOnly(root) {
    const t = text();
    root.replaceChildren();
    if (state === "loading") { root.append(el("p", "home-calendar-status", t.loading)); return true; }
    if (state === "error") {
      root.append(el("p", "home-calendar-status", t.error));
      const retry = el("button", "home-calendar-retry", t.retry);
      retry.type = "button";
      retry.addEventListener("click", load);
      root.append(retry);
      return true;
    }
    return false;
  }
  // The time zone the times are shown in: a labelled list of the zones and the device's own.
  function zonePicker() {
    const t = text();
    const label = el("label", "home-calendar-zone");
    label.append(el("span", "", t.zone));
    const select = el("select");
    select.dataset.calendarZone = "";
    const device = deviceZone();
    const option = (value, name) => { const node = el("option", "", name); node.value = value; select.append(node); };
    if (device) option(LOCAL, t.mine(zoneName(device)));
    zoneList().forEach(timeZone => option(timeZone, zoneName(timeZone)));
    select.value = choice === LOCAL && device ? LOCAL : zone();
    select.addEventListener("change", () => chooseZone(select.value, select.closest("[data-home-calendar], [data-home-calendar-page]")));
    label.append(select);
    return label;
  }
  function chooseZone(value, root) {
    choice = value === LOCAL || zoneList().includes(value) ? value : "";
    try { if (choice) localStorage.setItem(ZONE_KEY, choice); else localStorage.removeItem(ZONE_KEY); } catch { /* optional */ }
    arrange();
    // A selected day belongs to the previous zone's dates.
    for (const holder of [compact, full]) { holder.selected = ""; holder.expanded = false; }
    renderAll();
    // Rendering rebuilt the picker: the keyboard stays on it.
    root?.querySelector("[data-calendar-zone]")?.focus();
  }

  // The foot of a calendar: the time zone picker on the homepage (the full page has it at the top)
  // and the links. Nothing when there is neither.
  function footer({ picker = false, extra = null } = {}) {
    const t = text();
    const foot = el("div", "home-calendar-foot");
    if (picker) foot.append(zonePicker());
    const links = el("span", "home-calendar-foot-links");
    if (extra) links.append(extra);
    if (admin) {
      const manage = el("a", "home-calendar-admin", t.manage);
      manage.href = "/admin/calendar";
      links.append(manage);
    }
    if (links.childNodes.length) foot.append(links);
    return foot.childNodes.length ? foot : null;
  }

  // ----- the homepage widget -----
  const compact = { view: monthOf(currentDay()), selected: "", expanded: false };
  function renderWidget(focusDate) {
    if (!widget) return;
    const t = text();
    widget.setAttribute("aria-label", t.region);
    if (statusOnly(widget)) return;
    const today = currentDay();
    const rerender = date => renderWidget(date);
    widget.append(monthHead(compact, compact.view, rerender), monthGrid(compact, rerender));
    const list = el("div", "home-calendar-list");
    const dates = byDate();
    const shown = compact.selected ? dates.get(compact.selected) || [] : events.filter(item => item.day >= today);
    list.append(el("p", "home-calendar-list-title", compact.selected ? dayLabel(compact.selected) : t.upcoming));
    if (!events.length) list.append(el("p", "home-calendar-empty", t.none));
    else if (!shown.length) list.append(el("p", "home-calendar-empty", compact.selected ? t.noneDay : t.noneUpcoming));
    else {
      list.append(eventList(compact.expanded ? shown : shown.slice(0, VISIBLE), { compact: true }));
      if (shown.length > VISIBLE) {
        const more = el("button", "home-calendar-more", compact.expanded ? t.fewer : t.more(shown.length - VISIBLE));
        more.type = "button";
        more.addEventListener("click", () => { compact.expanded = !compact.expanded; renderWidget(); });
        list.append(more);
      }
    }
    const all = el("a", "home-calendar-all", t.all);
    all.href = "/events";
    list.append(footer({ picker: true, extra: all }));
    widget.append(list);
    if (focusDate) widget.querySelector(`[data-date="${focusDate}"]`)?.focus();
  }

  // ----- the full calendar page -----
  const full = { view: monthOf(currentDay()), selected: "", expanded: false, showPast: false, layout: initialLayout() };
  function initialLayout() {
    const fromUrl = new URLSearchParams(location.search).get("view");
    if (VIEWS.includes(fromUrl)) return fromUrl;
    try { const saved = localStorage.getItem(VIEW_KEY); if (VIEWS.includes(saved)) return saved; } catch { /* storage may be blocked */ }
    // Phones start with the list, which reads best on a narrow screen.
    return window.matchMedia("(max-width: 720px)").matches ? "agenda" : "monthly";
  }
  function chooseLayout(layout) {
    full.layout = layout;
    try { localStorage.setItem(VIEW_KEY, layout); } catch { /* optional */ }
    const url = new URL(location.href);
    url.searchParams.set("view", layout);
    history.replaceState(null, "", url);
    renderPage();
    page.querySelector(`[data-calendar-view="${layout}"]`)?.focus();
  }

  function pastToggle(list) {
    const t = text();
    const today = currentDay();
    const past = events.filter(item => item.day < today);
    if (!past.length) return null;
    const button = el("button", "home-calendar-more", full.showPast ? t.hidePast : t.showPast);
    button.type = "button";
    button.setAttribute("aria-expanded", String(full.showPast));
    button.addEventListener("click", () => { full.showPast = !full.showPast; renderPage(); });
    list.append(button);
    return past;
  }

  function monthlyView(container) {
    const t = text();
    const rerender = date => { renderPage(); if (date) page.querySelector(`[data-date="${date}"]`)?.focus(); };
    container.append(monthHead(full, full.view, rerender, { heading: false }), monthGrid(full, rerender, { chips: true }));
    const list = el("div", "home-calendar-list");
    const prefix = `${full.view.year}-${String(full.view.month).padStart(2, "0")}-`;
    const shown = full.selected ? byDate().get(full.selected) || [] : events.filter(item => item.day.startsWith(prefix));
    list.append(el("h2", "home-calendar-list-title", full.selected ? dayLabel(full.selected) : t.monthEvents));
    if (!events.length) list.append(el("p", "home-calendar-empty", t.none));
    else if (!shown.length) list.append(el("p", "home-calendar-empty", full.selected ? t.noneDay : t.noneMonth));
    else list.append(eventList(shown));
    container.append(list);
  }

  function agendaView(container) {
    const t = text();
    const today = currentDay();
    const upcoming = events.filter(item => item.day >= today);
    const wrap = el("div", "home-calendar-agenda");
    if (!events.length) wrap.append(el("p", "home-calendar-empty", t.none));
    else if (!upcoming.length) wrap.append(el("p", "home-calendar-empty", t.noneUpcoming));
    const groups = (items, title) => {
      let month = "";
      let list = null;
      if (title) wrap.append(el("h2", "home-calendar-agenda-section", title));
      for (const item of items) {
        const key = item.day.slice(0, 7);
        if (key !== month) {
          month = key;
          const [year, value] = key.split("-").map(Number);
          wrap.append(el("h3", "home-calendar-agenda-month", monthLabel(year, value)));
          list = el("ol", "home-calendar-agenda-list");
          wrap.append(list);
        }
        const row = el("li", "home-calendar-agenda-item");
        row.dataset.calendarEvent = item.id;
        const badge = el("div", "home-calendar-date-badge");
        const date = utcDate(item.day);
        badge.append(el("span", "home-calendar-date-day", String(date.getUTCDate())), el("span", "home-calendar-date-weekday", new Intl.DateTimeFormat(intl(), { timeZone: "UTC", weekday: "short" }).format(date)));
        const body = el("div", "home-calendar-agenda-body");
        const [time, local] = timeLines(item);
        body.append(el("p", "home-calendar-event-when", time));
        if (local) body.append(el("p", "home-calendar-event-local", local));
        body.append(el("h4", "home-calendar-agenda-title", item.title));
        if (item.description) body.append(el("p", "home-calendar-event-description", item.description));
        appendLink(body, item);
        row.append(badge, body);
        list.append(row);
      }
    };
    groups(upcoming);
    const past = pastToggle(wrap);
    if (past && full.showPast) groups([...past].reverse(), t.past);
    container.append(wrap);
  }

  function pinboardView(container) {
    const t = text();
    const today = currentDay();
    const upcoming = events.filter(item => item.day >= today);
    const wrap = el("div", "home-calendar-pinboard-wrap");
    if (!events.length) wrap.append(el("p", "home-calendar-empty", t.none));
    else if (!upcoming.length) wrap.append(el("p", "home-calendar-empty", t.noneUpcoming));
    const board = items => {
      const grid = el("ul", "home-calendar-pinboard");
      for (const item of items) {
        const card = el("li", "home-calendar-card");
        card.dataset.calendarEvent = item.id;
        const date = utcDate(item.day);
        const top = el("div", "home-calendar-card-date");
        top.append(
          el("span", "home-calendar-card-month", new Intl.DateTimeFormat(intl(), { timeZone: "UTC", month: "short" }).format(date)),
          el("span", "home-calendar-card-day", String(date.getUTCDate())),
          el("span", "home-calendar-card-weekday", new Intl.DateTimeFormat(intl(), { timeZone: "UTC", weekday: "short" }).format(date)),
        );
        const body = el("div", "home-calendar-card-body");
        body.append(el("h3", "home-calendar-card-title", item.title));
        const [time, local] = timeLines(item);
        body.append(el("p", "home-calendar-event-when", time));
        if (local) body.append(el("p", "home-calendar-event-local", local));
        if (item.description) body.append(el("p", "home-calendar-event-description", item.description));
        appendLink(body, item);
        card.append(top, body);
        grid.append(card);
      }
      wrap.append(grid);
    };
    if (upcoming.length) board(upcoming);
    const past = pastToggle(wrap);
    if (past && full.showPast) { wrap.append(el("h2", "home-calendar-agenda-section", t.past)); board([...past].reverse()); }
    container.append(wrap);
  }

  function renderPage() {
    if (!page) return;
    const t = text();
    page.setAttribute("aria-label", t.region);
    if (statusOnly(page)) return;
    const head = el("div", "home-calendar-page-head");
    const titles = el("div");
    titles.append(el("h1", "home-calendar-page-title", t.title), el("p", "home-calendar-page-intro", t.intro));
    const tabs = el("div", "home-calendar-views");
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", t.viewLabel);
    for (const layout of VIEWS) {
      const tab = el("button", "home-calendar-view", t.views[layout]);
      tab.type = "button";
      tab.dataset.calendarView = layout;
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-selected", String(layout === full.layout));
      tab.tabIndex = layout === full.layout ? 0 : -1;
      tab.addEventListener("click", () => chooseLayout(layout));
      tab.addEventListener("keydown", event => {
        const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
        if (step) { event.preventDefault(); chooseLayout(VIEWS[(VIEWS.indexOf(layout) + step + VIEWS.length) % VIEWS.length]); }
      });
      tabs.append(tab);
    }
    const controls = el("div", "home-calendar-page-controls");
    controls.append(zonePicker(), tabs);
    head.append(titles, controls);
    const body = el("div", `home-calendar-page-body view-${full.layout}`);
    body.setAttribute("role", "tabpanel");
    body.dataset.calendarLayout = full.layout;
    if (full.layout === "monthly") monthlyView(body);
    else if (full.layout === "agenda") agendaView(body);
    else pinboardView(body);
    const foot = footer();
    page.append(head, body, ...(foot ? [foot] : []));
  }

  function renderAll() { renderWidget(); renderPage(); }

  async function load() {
    state = "loading";
    renderAll();
    try {
      const response = await fetch("/api/home-calendar", { credentials: "same-origin", cache: "no-store" });
      if (!response.ok) throw new Error(String(response.status));
      const data = await response.json();
      if (!Array.isArray(data?.config?.events)) throw new Error("shape");
      published = data.config.events.filter(item => item && typeof item.id === "string" && typeof item.date === "string" && typeof item.title === "string");
      instants = data.instants && typeof data.instants === "object" ? data.instants : {};
      if (usableZone(data.config.defaultTimeZone)) defaultZone = data.config.defaultTimeZone;
      arrange();
      state = "ready";
    } catch {
      state = "error";
    }
    renderAll();
  }

  window.addEventListener("ihear:language", event => {
    const next = event.detail?.locale;
    locale = labels[next] ? next : localeFromDocument();
    renderAll();
  });
  // auth.js reports the session; only an administrator sees the link to the admin page.
  window.addEventListener("ihear:auth", event => {
    const next = Boolean(event.detail?.session?.user?.isAdmin);
    if (next !== admin) { admin = next; if (state === "ready") renderAll(); }
  });
  void load();
})();
