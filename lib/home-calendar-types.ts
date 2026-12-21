// The homepage calendar: one published document of events that administrators manage in
// /admin/calendar and visitors see on the homepage and on /events. Each event keeps the
// wall-clock time and the time zone it was entered in (US Eastern for a new event), so daylight
// saving time is followed. Visitors see US Eastern time first and can choose another time zone
// (2026-12, Justine: English and Eastern Time first, the visitor chooses).
// Event text is entered once and shown in every site language.
// No server-only imports: the admin page bundles this module for the browser too.

import { parseClock, parseIsoDate, validTimeZone, zonedInstant } from "./zoned-time";

export const HOME_CALENDAR_KEY = "home_calendar_v1";
/** The time zone the calendar shows first, and the one a new event is entered in. */
export const HOME_CALENDAR_TIME_ZONE = "America/New_York";
/** What a version-1 calendar means: until 2026-12 every time was entered in Taipei time. */
export const HOME_CALENDAR_LEGACY_TIME_ZONE = "Asia/Taipei";
export const HOME_CALENDAR_MAX_EVENTS = 200;
export const HOME_CALENDAR_LIMITS = { title: 120, description: 1000, linkUrl: 500, linkLabel: 60 } as const;
// The largest document (200 events at every limit) stays under the 400,000-character
// database limit of migration 027; the request limit leaves room for JSON escaping.
export const HOME_CALENDAR_MAX_BODY_BYTES = 900_000;
export const HOME_CALENDAR_MAX_RECORD_VERSION = 2_147_483_647;

export type HomeCalendarLink = { url: string; label: string };
export type HomeCalendarEvent = {
  id: string;
  title: string;
  date: string;
  startTime: string | null;
  endTime: string | null;
  /** The IANA time zone the date and times are in. An all-day event keeps its date in every zone. */
  timeZone: string;
  description: string;
  link: HomeCalendarLink | null;
};
export type HomeCalendarConfig = { schemaVersion: 2; defaultTimeZone: typeof HOME_CALENDAR_TIME_ZONE; events: HomeCalendarEvent[] };
/** When each timed event starts and ends (UTC), by event id; all-day events are left out. */
export type HomeCalendarInstants = Record<string, { start: string; end: string | null }>;
export type HomeCalendarRecord = { config: HomeCalendarConfig; recordVersion: number; updatedAt: string; updatedBy: string };
export type HomeCalendarValidationCode = "required" | "too_long" | "single_line" | "unsupported" | "invalid_date" | "invalid_time"
  | "invalid_time_zone" | "nonexistent_time" | "ambiguous_time"
  | "end_before_start" | "invalid_link" | "duplicate_id" | "too_many" | "invalid_request" | "too_large";

export class HomeCalendarValidationError extends Error {
  constructor(message: string, readonly field = "config", readonly code: HomeCalendarValidationCode = "invalid_request", readonly status = 400) {
    super(message);
    this.name = "HomeCalendarValidationError";
  }
}

export function emptyHomeCalendar(): HomeCalendarConfig {
  return { schemaVersion: 2, defaultTimeZone: HOME_CALENDAR_TIME_ZONE, events: [] };
}

const ID = /^[a-z0-9][a-z0-9-]{7,39}$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
// Control characters (other than a newline in the description), lone surrogates and
// the Unicode noncharacters cannot be stored.
const UNSUPPORTED = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export function homeCalendarCharacterCount(value: string) {
  return [...value].length;
}

function plainObject(value: unknown, field: string, keys: string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new HomeCalendarValidationError("Submit a calendar object.", field);
  const fields = value as Record<string, unknown>;
  if (Object.keys(fields).some(key => !keys.includes(key))) throw new HomeCalendarValidationError("The calendar contains unsupported fields.", field);
  return fields;
}

function text(value: unknown, field: string, max: number, options: { required: boolean; multiline: boolean }) {
  if (value === undefined || value === null) value = "";
  if (typeof value !== "string") throw new HomeCalendarValidationError("Enter text.", field);
  const normalized = value.replace(/\r\n?/g, "\n").trim();
  if (options.required && !normalized) throw new HomeCalendarValidationError("This field is required.", field, "required");
  if (!options.multiline && normalized.includes("\n")) throw new HomeCalendarValidationError("Keep this field on one line.", field, "single_line");
  if (UNSUPPORTED.test(normalized.replace(/\n/g, " "))) throw new HomeCalendarValidationError("Remove unsupported characters.", field, "unsupported");
  if (homeCalendarCharacterCount(normalized) > max) throw new HomeCalendarValidationError(`Use at most ${max} characters.`, field, "too_long");
  return normalized;
}

/** A real calendar date from 2000-01-01 to 2100-12-31. */
export function validHomeCalendarDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = DATE.exec(value);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  if (year < 2000 || year > 2100) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function time(value: unknown, field: string) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !TIME.test(value)) throw new HomeCalendarValidationError("Enter a time as HH:MM.", field, "invalid_time");
  return value;
}

// The longest IANA name has 32 characters; 64 leaves room without letting the document grow.
function zone(value: unknown, field: string) {
  if (typeof value !== "string" || value.length > 64 || !validTimeZone(value)) {
    throw new HomeCalendarValidationError("Choose a time zone.", field, "invalid_time_zone");
  }
  return value;
}

// Every read checks the same stored events, so each (date, time, zone) is worked out once per
// server instance. Bounded: at 4,000 entries (ten full calendars) it starts again.
const knownInstants = new Map<string, ReturnType<typeof zonedInstant> | null>();

/** The instant of a wall-clock time on a date in a time zone, or why the zone has no single such instant. */
function instantIn(date: string, clock: string, timeZone: string) {
  const key = `${date} ${clock} ${timeZone}`;
  const known = knownInstants.get(key);
  if (known !== undefined) return known;
  const day = parseIsoDate(date);
  const at = parseClock(clock);
  const found = day && at && validTimeZone(timeZone) ? zonedInstant(day, at, timeZone) : null;
  // Only well-formed input is remembered, so the keys stay short.
  if (found) {
    if (knownInstants.size >= 4000) knownInstants.clear();
    knownInstants.set(key, found);
  }
  return found;
}

// A time the zone skips (the clocks go forward) or has twice (they go back) is refused, never
// guessed: the same rule as a lesson's start (lib/zoned-time.ts).
function existsOnce(date: string, clock: string | null, timeZone: string, field: string) {
  if (!clock) return;
  const at = instantIn(date, clock, timeZone);
  if (at?.ok) return;
  if (at?.reason === "AMBIGUOUS") throw new HomeCalendarValidationError("This time happens twice on this date in this time zone. Choose another time.", field, "ambiguous_time");
  throw new HomeCalendarValidationError("This time does not exist on this date in this time zone. Choose another time.", field, "nonexistent_time");
}

function link(value: unknown, field: string): HomeCalendarLink | null {
  if (value === undefined || value === null) return null;
  const fields = plainObject(value, field, ["url", "label"]);
  const url = text(fields.url, `${field}.url`, HOME_CALENDAR_LIMITS.linkUrl, { required: false, multiline: false });
  const label = text(fields.label, `${field}.label`, HOME_CALENDAR_LIMITS.linkLabel, { required: false, multiline: false });
  if (!url) {
    if (label) throw new HomeCalendarValidationError("Enter the link address.", `${field}.url`, "required");
    return null;
  }
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new HomeCalendarValidationError("Enter a full web address starting with https://.", `${field}.url`, "invalid_link"); }
  // Only web links: no javascript:, data: or mailto: addresses and no embedded credentials.
  if (!["https:", "http:"].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password || /\s/.test(url)) {
    throw new HomeCalendarValidationError("Enter a full web address starting with https://.", `${field}.url`, "invalid_link");
  }
  return { url, label };
}

function event(value: unknown, index: number): HomeCalendarEvent {
  const field = `events.${index}`;
  const fields = plainObject(value, field, ["id", "title", "date", "startTime", "endTime", "timeZone", "description", "link"]);
  if (typeof fields.id !== "string" || !ID.test(fields.id)) throw new HomeCalendarValidationError("Reload the calendar before saving.", `${field}.id`);
  if (!validHomeCalendarDate(fields.date)) throw new HomeCalendarValidationError("Choose a date.", `${field}.date`, "invalid_date");
  const startTime = time(fields.startTime, `${field}.startTime`);
  const endTime = time(fields.endTime, `${field}.endTime`);
  if (endTime && !startTime) throw new HomeCalendarValidationError("Enter a start time first.", `${field}.startTime`, "required");
  if (startTime && endTime && endTime <= startTime) throw new HomeCalendarValidationError("The end time must be after the start time.", `${field}.endTime`, "end_before_start");
  const timeZone = zone(fields.timeZone, `${field}.timeZone`);
  existsOnce(fields.date, startTime, timeZone, `${field}.startTime`);
  existsOnce(fields.date, endTime, timeZone, `${field}.endTime`);
  return {
    id: fields.id,
    title: text(fields.title, `${field}.title`, HOME_CALENDAR_LIMITS.title, { required: true, multiline: false }),
    date: fields.date,
    startTime,
    endTime,
    timeZone,
    description: text(fields.description, `${field}.description`, HOME_CALENDAR_LIMITS.description, { required: false, multiline: true }),
    link: link(fields.link, `${field}.link`),
  };
}

/** Events in stored order: by their own date, all-day events first, then by the instant they
 *  start and by title. The pages order them again by the day in the visitor's time zone. */
export function sortHomeCalendarEvents(events: HomeCalendarEvent[]) {
  const starts = new Map(events.map(item => [item, homeCalendarStartInstant(item)?.getTime() ?? 0]));
  return [...events].sort((a, b) => a.date.localeCompare(b.date)
    || Number(Boolean(a.startTime)) - Number(Boolean(b.startTime))
    || starts.get(a)! - starts.get(b)!
    || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}

/** A stored version-1 calendar (every time in Taipei time) read as version 2, each event keeping
 *  Taipei as its time zone. Anything else is returned unchanged for the parser to judge. Only
 *  stored documents are upgraded: a request must already be version 2. */
export function upgradeHomeCalendarConfig(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const fields = value as Record<string, unknown>;
  if (fields.schemaVersion !== 1 || fields.timeZone !== HOME_CALENDAR_LEGACY_TIME_ZONE || !Array.isArray(fields.events)) return value;
  const others = Object.fromEntries(Object.entries(fields).filter(([key]) => !["schemaVersion", "timeZone", "events"].includes(key)));
  return {
    ...others, schemaVersion: 2, defaultTimeZone: HOME_CALENDAR_TIME_ZONE,
    events: fields.events.map(item => item && typeof item === "object" && !Array.isArray(item) ? { ...item, timeZone: HOME_CALENDAR_LEGACY_TIME_ZONE } : item),
  };
}

export function parseHomeCalendarConfig(value: unknown): HomeCalendarConfig {
  const fields = plainObject(value, "config", ["schemaVersion", "defaultTimeZone", "events"]);
  if (fields.schemaVersion !== 2 || fields.defaultTimeZone !== HOME_CALENDAR_TIME_ZONE) throw new HomeCalendarValidationError("Reload the calendar before saving.");
  if (!Array.isArray(fields.events)) throw new HomeCalendarValidationError("Submit a list of events.", "events");
  if (fields.events.length > HOME_CALENDAR_MAX_EVENTS) {
    throw new HomeCalendarValidationError(`The calendar can hold at most ${HOME_CALENDAR_MAX_EVENTS} events. Delete past events first.`, "events", "too_many");
  }
  const events = fields.events.map(event);
  const ids = new Set<string>();
  for (const [index, item] of events.entries()) {
    if (ids.has(item.id)) throw new HomeCalendarValidationError("Reload the calendar before saving.", `events.${index}.id`, "duplicate_id");
    ids.add(item.id);
  }
  return { schemaVersion: 2, defaultTimeZone: HOME_CALENDAR_TIME_ZONE, events: sortHomeCalendarEvents(events) };
}

/** When each timed event starts and ends. The server works this out once, so every visitor's
 *  page shows the same moment whatever time-zone data its browser has. */
export function homeCalendarInstants(config: HomeCalendarConfig): HomeCalendarInstants {
  const instants: HomeCalendarInstants = {};
  for (const item of config.events) {
    const start = homeCalendarStartInstant(item);
    if (start) instants[item.id] = { start: start.toISOString(), end: homeCalendarEndInstant(item)?.toISOString() ?? null };
  }
  return instants;
}

/** What visitors receive: the events, their instants and the version, never the editor's identity. */
export function publicHomeCalendar(record: HomeCalendarRecord) {
  return { config: record.config, recordVersion: record.recordVersion, instants: homeCalendarInstants(record.config) };
}

/** Changed event ids for the audit log, bounded to the column's 80 entries. */
export function homeCalendarChangedFields(previous: HomeCalendarConfig, next: HomeCalendarConfig) {
  const before = new Map(previous.events.map(item => [item.id, JSON.stringify(item)]));
  const after = new Map(next.events.map(item => [item.id, JSON.stringify(item)]));
  const fields: string[] = [];
  for (const [id, value] of after) {
    if (!before.has(id)) fields.push(`events.${id}.created`);
    else if (before.get(id) !== value) fields.push(`events.${id}.updated`);
  }
  for (const id of before.keys()) if (!after.has(id)) fields.push(`events.${id}.deleted`);
  return fields.length <= 80 ? fields : [...fields.slice(0, 79), `+${fields.length - 79} more events`];
}

/** The instant an event starts in its own time zone; null for an all-day event. */
export function homeCalendarStartInstant(item: Pick<HomeCalendarEvent, "date" | "startTime" | "timeZone">) {
  const at = item.startTime ? instantIn(item.date, item.startTime, item.timeZone) : null;
  return at?.ok ? new Date(at.instant) : null;
}

/** The instant an event ends; null when it has no end time. */
export function homeCalendarEndInstant(item: Pick<HomeCalendarEvent, "date" | "endTime" | "timeZone">) {
  const at = item.endTime ? instantIn(item.date, item.endTime, item.timeZone) : null;
  return at?.ok ? new Date(at.instant) : null;
}
