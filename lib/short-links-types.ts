// Short links and link collections (2026-12-10): ihearus.org/<name> and ihearus.org/<name>/<link>,
// managed in /admin/links. One published document in site_settings (key short_links_v1), saved
// like the homepage calendar (lib/home-calendar-store.ts). A first-level name either forwards
// straight to one address ("redirect") or shows a page of its links ("collection"); each
// second-level link forwards to its own address. Text is entered once and shown in every site
// language; the page around it follows the visitor's language.
//
// Paths only: no subdomain is created. A name can never take over a route of the site
// (SHORT_LINKS_RESERVED_SLUGS, checked again when a visitor arrives), and a chain of forwards that
// would come back to itself is refused when saving.

export const SHORT_LINKS_KEY = "short_links_v1";
export const SHORT_LINKS_LIMITS = { slug: 40, title: 120, description: 1000, linkDescription: 200, target: 1000 } as const;
export const SHORT_LINKS_MAX_ENTRIES = 100;
export const SHORT_LINKS_MAX_LINKS_PER_ENTRY = 50;
export const SHORT_LINKS_MAX_LINKS = 300;
// The serialized document stays within the 300,000-character database limit of the draft migration
// db/short-links/033_short_links.sql; the request limit leaves room for JSON escaping.
export const SHORT_LINKS_MAX_DOCUMENT_CHARACTERS = 300_000;
export const SHORT_LINKS_MAX_BODY_BYTES = 1_000_000;
export const SHORT_LINKS_MAX_RECORD_VERSION = 2_147_483_647;
// The most forwards from one short link to another before a chain is refused.
export const SHORT_LINKS_MAX_HOPS = 5;
export const SHORT_LINK_KINDS = ["form", "homework", "video", "document", "other"] as const;
// The site's own addresses: a target on one of them may lead back to a short link.
export const SHORT_LINKS_SITE_HOSTS = ["ihearus.org", "www.ihearus.org"] as const;

// 2026-12-09: /reflection forwards to the tutors' lesson-reflection form, a Google Apps Script web
// app that iHear owns and edits (it was a fixed redirect in next.config.mjs until this feature).
// Kept here as the built-in entry: it answers while the database row does not exist yet, and when
// the database cannot be reached. The draft migration seeds the same entry.
export const REFLECTION_FORM_URL = "https://script.google.com/macros/s/AKfycbzB2jrVcUq8sMGL2YQtCZn5iO780tAPCsOZM-g4R9t4_mdPXzXV4MQSBad5zeoYR3nh/exec";
export const REFLECTION_ENTRY_ID = "builtin-reflection";

// Names a first-level short link may never take: every top-level route and file of the site (the
// app/ folders, the public pages, the files scripts/prepare-public.mjs puts in public/, the
// next.config.mjs redirects) and a few names kept for the site's own future use.
// tests/short-links-routes.test.mjs fails when a new route is missing here.
export const SHORT_LINKS_RESERVED_SLUGS: ReadonlySet<string> = new Set([
  // app/ (static folders take precedence over [publicPage] anyway)
  "academy", "admin", "api", "auth-error", "classroom", "team",
  // lib/public-page.ts PUBLIC_PAGES and the root HTML pages
  "about", "programs", "impact", "submit-bio", "stories", "get-involved", "donate", "resources", "faq",
  "contact", "events", "privacy", "index",
  // public/ (scripts/prepare-public.mjs)
  "assets", "robots", "sitemap", "cname", "favicon",
  // kept for the site itself
  "auth", "login", "logout", "signin", "signout", "sign-in", "sign-out", "account", "accounts", "home",
  "static", "media", "images", "img", "files", "uploads", "download", "downloads", "health", "status",
  "manifest", "service-worker", "sw", "next", "vercel", "www", "ihear", "links", "go", "null", "undefined",
]);

export type ShortLinkKind = typeof SHORT_LINK_KINDS[number];
export type ShortLinkMode = "redirect" | "collection";
export type ShortLinkItem = {
  id: string; slug: string; title: string; kind: ShortLinkKind; target: string; description: string;
  enabled: boolean;
  // Shown on the entry's collection page. A link that is not listed still forwards.
  listed: boolean;
};
export type ShortLinkEntry = {
  id: string; slug: string; mode: ShortLinkMode;
  // The address a "redirect" entry forwards to; empty for a "collection".
  target: string;
  // The collection page's heading (required for a collection) and its introduction.
  title: string; description: string;
  enabled: boolean; links: ShortLinkItem[];
};
export type ShortLinksConfig = { schemaVersion: 1; entries: ShortLinkEntry[] };
export type ShortLinksRecord = { config: ShortLinksConfig; recordVersion: number; updatedAt: string; updatedBy: string };
export type ShortLinksValidationCode = "required" | "too_long" | "single_line" | "unsupported" | "invalid_slug" | "reserved"
  | "duplicate_slug" | "invalid_target" | "not_https" | "credentials" | "not_public_host" | "loop" | "too_many_hops"
  | "duplicate_id" | "too_many" | "invalid_request" | "too_large";

export class ShortLinksValidationError extends Error {
  constructor(message: string, readonly field = "config", readonly code: ShortLinksValidationCode = "invalid_request", readonly status = 400) {
    super(message);
    this.name = "ShortLinksValidationError";
  }
}

export function emptyShortLinks(): ShortLinksConfig {
  return { schemaVersion: 1, entries: [] };
}

/** The built-in document: /reflection only, exactly as the next.config.mjs redirect sent it. */
export function builtinShortLinks(): ShortLinksConfig {
  return {
    schemaVersion: 1,
    entries: [{
      id: REFLECTION_ENTRY_ID, slug: "reflection", mode: "redirect", target: REFLECTION_FORM_URL,
      title: "Reflection", description: "", enabled: true, links: [],
    }],
  };
}

const ID = /^[a-z0-9][a-z0-9-]{7,39}$/;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
// Control characters (other than a newline in a description), lone surrogates, the Unicode
// noncharacters, and the invisible marks that can make text read differently from what it is
// (direction overrides and isolates, zero-width space, byte-order mark) cannot be stored. The
// zero-width joiners stay allowed: emoji need them.
const UNSUPPORTED = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const INVISIBLE = /[​‎‏‪-‮⁦-⁩﻿]/;
// Top-level names that are not on the public internet.
const PRIVATE_TLDS = new Set(["localhost", "local", "internal", "intranet", "invalid", "test", "example", "onion", "arpa", "home", "lan", "corp", "localdomain"]);

export function shortLinksCharacterCount(value: string) {
  return [...value].length;
}

/** Whether a name has the form of a short link (lowercase letters, digits and inner hyphens). */
export function validShortLinkSlug(value: unknown): value is string {
  return typeof value === "string" && SLUG.test(value);
}

export function isReservedShortLinkSlug(value: string) {
  return SHORT_LINKS_RESERVED_SLUGS.has(value.toLowerCase());
}

function plainObject(value: unknown, field: string, keys: string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ShortLinksValidationError("Submit an object.", field);
  const fields = value as Record<string, unknown>;
  if (Object.keys(fields).some(key => !keys.includes(key))) throw new ShortLinksValidationError("The request contains unsupported fields.", field);
  return fields;
}

function text(value: unknown, field: string, max: number, options: { required: boolean; multiline: boolean }) {
  if (value === undefined || value === null) value = "";
  if (typeof value !== "string") throw new ShortLinksValidationError("Enter text.", field);
  const normalized = value.replace(/\r\n?/g, "\n").trim();
  if (options.required && !normalized) throw new ShortLinksValidationError("This field is required.", field, "required");
  if (!options.multiline && normalized.includes("\n")) throw new ShortLinksValidationError("Keep this field on one line.", field, "single_line");
  if (UNSUPPORTED.test(normalized.replace(/\n/g, " ")) || INVISIBLE.test(normalized)) throw new ShortLinksValidationError("Remove unsupported characters.", field, "unsupported");
  if (shortLinksCharacterCount(normalized) > max) throw new ShortLinksValidationError(`Use at most ${max} characters.`, field, "too_long");
  return normalized;
}

function flag(value: unknown, field: string) {
  if (typeof value !== "boolean") throw new ShortLinksValidationError("Choose yes or no.", field);
  return value;
}

function slug(value: unknown, field: string) {
  const normalized = text(value, field, SHORT_LINKS_LIMITS.slug, { required: true, multiline: false }).toLowerCase();
  if (!SLUG.test(normalized)) {
    throw new ShortLinksValidationError("Use lowercase letters, digits and hyphens (not first or last).", field, "invalid_slug");
  }
  return normalized;
}

/** A host name on the public internet: a domain name with a dot, not an IP address or a local name. */
export function publicShortLinkHost(hostname: string) {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (!host || host.startsWith("[") || host.includes(":")) return false;
  // The URL parser turns every other IPv4 spelling (0x7f.1, 2130706433) into this form.
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return false;
  const labels = host.split(".");
  if (labels.length < 2 || labels.some(label => !label)) return false;
  const top = labels[labels.length - 1];
  return !PRIVATE_TLDS.has(top) && !/^\d+$/.test(top);
}

/**
 * A full https:// address on the public internet, returned in the URL parser's canonical form (a
 * domain name in Unicode comes back as its xn-- form; the path and query are kept as entered).
 */
export function parseShortLinkTarget(value: unknown, field: string) {
  const raw = text(value, field, SHORT_LINKS_LIMITS.target, { required: true, multiline: false });
  if (/\s/.test(raw)) throw new ShortLinksValidationError("Remove the spaces from the address.", field, "invalid_target");
  let url: URL;
  try { url = new URL(raw); } catch { throw new ShortLinksValidationError("Enter a full address starting with https://.", field, "invalid_target"); }
  if (url.protocol !== "https:") throw new ShortLinksValidationError("Only https:// addresses can be used.", field, "not_https");
  if (url.username || url.password) throw new ShortLinksValidationError("The address must not contain a user name or password.", field, "credentials");
  if (!publicShortLinkHost(url.hostname)) throw new ShortLinksValidationError("Use an address on the public internet (a domain name, not an IP address).", field, "not_public_host");
  const href = url.href;
  if (shortLinksCharacterCount(href) > SHORT_LINKS_LIMITS.target) throw new ShortLinksValidationError(`Use at most ${SHORT_LINKS_LIMITS.target} characters.`, field, "too_long");
  return href;
}

function kind(value: unknown, field: string): ShortLinkKind {
  if (typeof value !== "string" || !(SHORT_LINK_KINDS as readonly string[]).includes(value)) throw new ShortLinksValidationError("Choose a type.", field);
  return value as ShortLinkKind;
}

function id(value: unknown, field: string) {
  if (typeof value !== "string" || !ID.test(value)) throw new ShortLinksValidationError("Reload the page before saving.", field);
  return value;
}

function link(value: unknown, field: string): ShortLinkItem {
  const fields = plainObject(value, field, ["id", "slug", "title", "kind", "target", "description", "enabled", "listed"]);
  return {
    id: id(fields.id, `${field}.id`),
    slug: slug(fields.slug, `${field}.slug`),
    title: text(fields.title, `${field}.title`, SHORT_LINKS_LIMITS.title, { required: true, multiline: false }),
    kind: kind(fields.kind, `${field}.kind`),
    target: parseShortLinkTarget(fields.target, `${field}.target`),
    description: text(fields.description, `${field}.description`, SHORT_LINKS_LIMITS.linkDescription, { required: false, multiline: false }),
    enabled: flag(fields.enabled, `${field}.enabled`),
    listed: flag(fields.listed, `${field}.listed`),
  };
}

function entry(value: unknown, index: number): ShortLinkEntry {
  const field = `entries.${index}`;
  const fields = plainObject(value, field, ["id", "slug", "mode", "target", "title", "description", "enabled", "links"]);
  if (fields.mode !== "redirect" && fields.mode !== "collection") throw new ShortLinksValidationError("Choose how the link opens.", `${field}.mode`);
  const mode: ShortLinkMode = fields.mode;
  if (!Array.isArray(fields.links)) throw new ShortLinksValidationError("Submit a list of links.", `${field}.links`);
  if (fields.links.length > SHORT_LINKS_MAX_LINKS_PER_ENTRY) {
    throw new ShortLinksValidationError(`A short link can hold at most ${SHORT_LINKS_MAX_LINKS_PER_ENTRY} links.`, `${field}.links`, "too_many");
  }
  const links = fields.links.map((item, linkIndex) => link(item, `${field}.links.${linkIndex}`));
  const slugs = new Set<string>();
  for (const [linkIndex, item] of links.entries()) {
    if (slugs.has(item.slug)) throw new ShortLinksValidationError("Another link here already uses this name.", `${field}.links.${linkIndex}.slug`, "duplicate_slug");
    slugs.add(item.slug);
  }
  return {
    id: id(fields.id, `${field}.id`),
    slug: slug(fields.slug, `${field}.slug`),
    mode,
    // A collection keeps no address of its own: whatever was there is dropped, never forwarded to.
    target: mode === "redirect" ? parseShortLinkTarget(fields.target, `${field}.target`) : "",
    title: text(fields.title, `${field}.title`, SHORT_LINKS_LIMITS.title, { required: mode === "collection", multiline: false }),
    description: text(fields.description, `${field}.description`, SHORT_LINKS_LIMITS.description, { required: false, multiline: true }),
    enabled: flag(fields.enabled, `${field}.enabled`),
    links,
  };
}

export type ShortLinkResolution =
  | { kind: "redirect"; target: string }
  | { kind: "collection"; entry: ShortLinkEntry; links: ShortLinkItem[] }
  | { kind: "none" };

/** Whether a path of one or two names could be a short link at all (decided without any data). */
export function shortLinkPathCanMatch(segments: string[]) {
  if (segments.length < 1 || segments.length > 2) return false;
  const [first, second] = segments.map(segment => segment.toLowerCase());
  if (!SLUG.test(first) || SHORT_LINKS_RESERVED_SLUGS.has(first)) return false;
  return second === undefined || SLUG.test(second);
}

/**
 * What a visitor gets at /<first> or /<first>/<second> (names compared in lowercase). Only enabled
 * entries and links answer; a collection page lists only the links that are enabled and listed.
 */
export function resolveShortLink(config: ShortLinksConfig, segments: string[]): ShortLinkResolution {
  if (!shortLinkPathCanMatch(segments)) return { kind: "none" };
  const [first, second] = segments.map(segment => segment.toLowerCase());
  const found = config.entries.find(item => item.slug === first && item.enabled);
  if (!found) return { kind: "none" };
  if (second === undefined) {
    if (found.mode === "redirect") return found.target ? { kind: "redirect", target: found.target } : { kind: "none" };
    return { kind: "collection", entry: found, links: found.links.filter(item => item.enabled && item.listed) };
  }
  const item = found.links.find(candidate => candidate.slug === second && candidate.enabled);
  return item ? { kind: "redirect", target: item.target } : { kind: "none" };
}

/** The names a target on one of the site's own hosts points at, or null when it leaves the site. */
function sitePath(target: string, siteHosts: Set<string>) {
  const url = new URL(target);
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!siteHosts.has(host) && !siteHosts.has(url.host.toLowerCase())) return null;
  // The site serves /a/ as /a. Empty names are skipped as well, to stay on the safe side.
  return url.pathname.split("/").filter(Boolean).map(segment => {
    try { return decodeURIComponent(segment).toLowerCase(); } catch { return segment.toLowerCase(); }
  });
}

/**
 * Refuses a forward that would come back to itself through the site's own short links, and a chain
 * of more than SHORT_LINKS_MAX_HOPS short links. Only today's enabled entries and links are
 * followed; every save checks the whole document again, so enabling one later is checked then.
 */
export function checkShortLinkLoops(config: ShortLinksConfig, extraSiteHosts: readonly string[] = []) {
  const hosts = new Set<string>([...SHORT_LINKS_SITE_HOSTS, ...extraSiteHosts.map(host => host.toLowerCase())]);
  const starts: Array<{ field: string; target: string }> = [];
  config.entries.forEach((item, index) => {
    if (!item.enabled) return;
    if (item.mode === "redirect" && item.target) starts.push({ field: `entries.${index}.target`, target: item.target });
    item.links.forEach((child, linkIndex) => {
      if (child.enabled) starts.push({ field: `entries.${index}.links.${linkIndex}.target`, target: child.target });
    });
  });
  for (const start of starts) {
    const seen = new Set<string>();
    let target = start.target;
    for (;;) {
      const segments = sitePath(target, hosts);
      if (!segments) break;
      const next = resolveShortLink(config, segments);
      if (next.kind !== "redirect") break;
      const key = segments.join("/");
      if (seen.has(key)) throw new ShortLinksValidationError("This address leads back to itself through the site's short links.", start.field, "loop");
      seen.add(key);
      if (seen.size > SHORT_LINKS_MAX_HOPS) {
        throw new ShortLinksValidationError(`This address passes through more than ${SHORT_LINKS_MAX_HOPS} short links.`, start.field, "too_many_hops");
      }
      target = next.target;
    }
  }
}

export type ShortLinksParseOptions = {
  // Saving: names the site has taken since are refused, and so are loops. A stored document is
  // read without these, so a route added later never takes every other link down with it.
  forSave?: boolean;
  // The address the request came to (e.g. a preview's own host), also treated as the site's own.
  siteHosts?: readonly string[];
};

export function parseShortLinksConfig(value: unknown, options: ShortLinksParseOptions = {}): ShortLinksConfig {
  const fields = plainObject(value, "config", ["schemaVersion", "entries"]);
  if (fields.schemaVersion !== 1) throw new ShortLinksValidationError("Reload the page before saving.");
  if (!Array.isArray(fields.entries)) throw new ShortLinksValidationError("Submit a list of short links.", "entries");
  if (fields.entries.length > SHORT_LINKS_MAX_ENTRIES) {
    throw new ShortLinksValidationError(`The site can hold at most ${SHORT_LINKS_MAX_ENTRIES} short links.`, "entries", "too_many");
  }
  const entries = fields.entries.map(entry);
  const ids = new Set<string>();
  const slugs = new Set<string>();
  let links = 0;
  for (const [index, item] of entries.entries()) {
    if (slugs.has(item.slug)) throw new ShortLinksValidationError("Another short link already uses this name.", `entries.${index}.slug`, "duplicate_slug");
    slugs.add(item.slug);
    if (options.forSave && SHORT_LINKS_RESERVED_SLUGS.has(item.slug)) {
      throw new ShortLinksValidationError("This name belongs to a page of the site. Choose another.", `entries.${index}.slug`, "reserved");
    }
    for (const [field, itemId] of [[`entries.${index}.id`, item.id], ...item.links.map((child, linkIndex) => [`entries.${index}.links.${linkIndex}.id`, child.id])]) {
      if (ids.has(itemId)) throw new ShortLinksValidationError("Reload the page before saving.", field, "duplicate_id");
      ids.add(itemId);
    }
    links += item.links.length;
  }
  if (links > SHORT_LINKS_MAX_LINKS) throw new ShortLinksValidationError(`The site can hold at most ${SHORT_LINKS_MAX_LINKS} links in all.`, "entries", "too_many");
  // Checked in the order submitted, so an error's field names the entry as the editor sent it.
  if (options.forSave) checkShortLinkLoops({ schemaVersion: 1, entries }, options.siteHosts);
  const config: ShortLinksConfig = { schemaVersion: 1, entries: [...entries].sort((a, b) => a.slug.localeCompare(b.slug)) };
  if (JSON.stringify(config).length > SHORT_LINKS_MAX_DOCUMENT_CHARACTERS) {
    throw new ShortLinksValidationError("The short links are too large to save. Shorten or remove some.", "entries", "too_large");
  }
  return config;
}

/**
 * Changes for the audit log by name (first/second), bounded to the column's 80 entries. Where a
 * link sends visitors is logged by its host only ("class-a.target example.org", or "old -> new"):
 * enough to see who pointed a link at which site, without copying a form's own query into the log.
 */
export function shortLinksChangedFields(previous: ShortLinksConfig, next: ShortLinksConfig) {
  const hostOf = (target: string) => {
    try { return target ? new URL(target).host : ""; } catch { return ""; }
  };
  const flatten = (config: ShortLinksConfig) => {
    const items = new Map<string, { name: string; value: string; host: string }>();
    for (const item of config.entries) {
      const { links, ...own } = item;
      items.set(item.id, { name: item.slug, value: JSON.stringify(own), host: hostOf(item.target) });
      for (const child of links) items.set(child.id, { name: `${item.slug}/${child.slug}`, value: JSON.stringify(child), host: hostOf(child.target) });
    }
    // The order of the links on a collection page is part of the entry.
    for (const item of config.entries) {
      const current = items.get(item.id)!;
      current.value += `|${item.links.map(child => child.id).join(",")}`;
    }
    return items;
  };
  const before = flatten(previous);
  const after = flatten(next);
  const fields: string[] = [];
  for (const [itemId, item] of after) {
    const old = before.get(itemId);
    if (!old) {
      fields.push(`${item.name}.created`);
      if (item.host) fields.push(`${item.name}.target ${item.host}`);
    } else if (old.value !== item.value) {
      fields.push(old.name === item.name ? `${item.name}.updated` : `${old.name}>${item.name}.updated`);
      if (old.host !== item.host) fields.push(`${item.name}.target ${old.host || "-"} -> ${item.host || "-"}`);
    }
  }
  for (const [itemId, item] of before) if (!after.has(itemId)) fields.push(`${item.name}.deleted`);
  return fields.length <= 80 ? fields : [...fields.slice(0, 79), `+${fields.length - 79} more changes`];
}
