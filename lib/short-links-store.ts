import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import postgres from "postgres";

import type { AdminActivity } from "./admin-store";
import {
  SHORT_LINKS_KEY,
  SHORT_LINKS_MAX_RECORD_VERSION,
  ShortLinksValidationError,
  builtinShortLinks,
  parseShortLinksConfig,
  shortLinksChangedFields,
  shortLinksCharacterCount,
  type ShortLinksConfig,
  type ShortLinksRecord,
} from "./short-links-types";

// The same storage pattern as the homepage calendar (lib/home-calendar-store.ts): one site_settings
// row with a record version, an optimistic version check on every save, and the audit entry written
// in the same transaction. Visitors read through a short per-instance cache, so a burst of requests
// for names that do not exist costs at most one database read every few seconds.

export class ShortLinksUnavailableError extends Error {
  constructor(message = "The short links are temporarily unavailable.") {
    super(message);
    this.name = "ShortLinksUnavailableError";
  }
}

/** The database has no short_links_v1 row: the draft migration 033 has not been applied there. */
export class ShortLinksNotInstalledError extends ShortLinksUnavailableError {
  constructor() {
    super("The short links are not set up in this database yet.");
    this.name = "ShortLinksNotInstalledError";
  }
}

export class ShortLinksConflictError extends Error {
  constructor() {
    super("Another administrator saved the short links. Reload them before saving.");
    this.name = "ShortLinksConflictError";
  }
}

type SettingsRow = { value: string; record_version: number; updated_at: Date | string; updated_by: string };
type LocalDocument = { record: ShortLinksRecord; activity: AdminActivity[] };
type UpdateInput = { config: ShortLinksConfig; expectedVersion: number; updatedBy: string; updatedByRole: "owner" | "editor"; siteHosts?: readonly string[] };
const databaseUrl = process.env.IHEAR_FORCE_FILE_STORE === "1" ? "" : process.env.POSTGRES_URL || process.env.DATABASE_URL || "";
const hosted = Boolean(process.env.VERCEL || process.env.NETLIFY || process.env.CONTEXT);
const localPath = path.join(process.env.IHEAR_TEST_DATA_DIR || path.join(process.cwd(), "data"), "short-links.json");
// How long one instance answers visitors from what it read last, and how long it may keep using that
// when the database cannot be reached.
export const SHORT_LINKS_CACHE_MS = 10_000;
export const SHORT_LINKS_STALE_MS = 10 * 60_000;
export const SHORT_LINKS_READ_TIMEOUT_MS = 2_000;
export const SHORT_LINKS_RETRY_MS = 5_000;
const globalForLinks = globalThis as typeof globalThis & {
  ihearShortLinksSql?: ReturnType<typeof postgres>;
  ihearShortLinksQueues?: Map<string, Promise<unknown>>;
  ihearShortLinksCache?: { config: ShortLinksConfig; readAt: number } | null;
  ihearShortLinksReading?: Promise<ShortLinksConfig> | null;
  ihearShortLinksFailedAt?: number | null;
};

function sqlClient() {
  if (!databaseUrl) return null;
  if (!globalForLinks.ihearShortLinksSql) {
    globalForLinks.ihearShortLinksSql = postgres(databaseUrl, {
      max: 2, prepare: false,
      ssl: process.env.POSTGRES_SSL === "disable" ? false : "require",
      connect_timeout: 5, idle_timeout: 20,
    });
  }
  return globalForLinks.ihearShortLinksSql;
}

function validVersion(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= SHORT_LINKS_MAX_RECORD_VERSION;
}

function storedRecord(value: unknown): ShortLinksRecord {
  try {
    if (!value || typeof value !== "object") throw new Error();
    const record = value as ShortLinksRecord;
    if (!validVersion(record.recordVersion) || typeof record.updatedAt !== "string"
      || !Number.isFinite(Date.parse(record.updatedAt)) || typeof record.updatedBy !== "string"
      || !record.updatedBy.trim() || shortLinksCharacterCount(record.updatedBy) > 320) throw new Error();
    return {
      // Read as stored: a name the site has taken since is refused only when saving (and never
      // answered to visitors, see resolveShortLink), so it cannot take the other links down.
      config: parseShortLinksConfig(record.config), recordVersion: record.recordVersion,
      updatedAt: new Date(record.updatedAt).toISOString(), updatedBy: record.updatedBy,
    };
  } catch {
    throw new ShortLinksUnavailableError();
  }
}

function fromRow(row: SettingsRow | undefined) {
  if (!row) throw new ShortLinksNotInstalledError();
  try {
    return storedRecord({ config: JSON.parse(row.value), recordVersion: row.record_version, updatedAt: new Date(row.updated_at).toISOString(), updatedBy: row.updated_by });
  } catch {
    throw new ShortLinksUnavailableError();
  }
}

function defaultLocalDocument(): LocalDocument {
  return { record: { config: builtinShortLinks(), recordVersion: 1, updatedAt: new Date(0).toISOString(), updatedBy: "local-seed" }, activity: [] };
}

async function readLocalDocument(): Promise<LocalDocument> {
  // A hosted deployment without its database reports unavailable, never an empty document.
  if (hosted) throw new ShortLinksUnavailableError();
  try {
    const document = JSON.parse(await readFile(localPath, "utf8")) as LocalDocument;
    if (!Array.isArray(document.activity)) throw new ShortLinksUnavailableError();
    return { record: storedRecord(document.record), activity: document.activity };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return defaultLocalDocument();
    throw new ShortLinksUnavailableError();
  }
}

/** The whole document with its version, for administrators. Never cached. */
export async function readShortLinks(): Promise<ShortLinksRecord> {
  try {
    const sql = sqlClient();
    if (!sql) return (await readLocalDocument()).record;
    const [row] = await sql<SettingsRow[]>`
      SELECT value, record_version, updated_at, updated_by
      FROM public.site_settings WHERE key = ${SHORT_LINKS_KEY}
    `;
    return fromRow(row);
  } catch (error) {
    if (error instanceof ShortLinksUnavailableError) throw error;
    throw new ShortLinksUnavailableError();
  }
}

/** A read that has not answered in this time counts as failed (a lock, a full pool, a slow network). */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ShortLinksUnavailableError()), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * The document for visitors. Without the database row (the migration not applied yet) the
 * built-in document answers, so /reflection keeps working; when the database cannot be reached,
 * what this instance read in the last SHORT_LINKS_STALE_MS answers, else the error is thrown.
 *
 * A read waits at most SHORT_LINKS_READ_TIMEOUT_MS, and after a failure this instance does not ask
 * the database again for SHORT_LINKS_RETRY_MS: when the database is in trouble, visitors (and
 * scanners trying /wp-login and the like) must not add one query per request to it.
 */
export async function readShortLinksForVisitors(now = Date.now()): Promise<ShortLinksConfig> {
  const cached = globalForLinks.ihearShortLinksCache;
  if (cached && now - cached.readAt < SHORT_LINKS_CACHE_MS) return cached.config;
  const staleCopy = () => (cached && now - cached.readAt < SHORT_LINKS_STALE_MS ? cached.config : null);
  const failedAt = globalForLinks.ihearShortLinksFailedAt;
  if (!globalForLinks.ihearShortLinksReading && typeof failedAt === "number" && now - failedAt < SHORT_LINKS_RETRY_MS) {
    const copy = staleCopy();
    if (copy) return copy;
    throw new ShortLinksUnavailableError();
  }
  if (!globalForLinks.ihearShortLinksReading) {
    globalForLinks.ihearShortLinksReading = withTimeout(readShortLinks(), SHORT_LINKS_READ_TIMEOUT_MS)
      .then(record => record.config, error => {
        if (error instanceof ShortLinksNotInstalledError) return builtinShortLinks();
        throw error;
      })
      .then(
        config => {
          globalForLinks.ihearShortLinksCache = { config, readAt: Date.now() };
          globalForLinks.ihearShortLinksFailedAt = null;
          return config;
        },
        error => { globalForLinks.ihearShortLinksFailedAt = Date.now(); throw error; },
      )
      .finally(() => { globalForLinks.ihearShortLinksReading = null; });
  }
  try {
    return await globalForLinks.ihearShortLinksReading;
  } catch (error) {
    const copy = staleCopy();
    if (copy) return copy;
    throw error;
  }
}

/** Forget what this instance read, and any failure it remembers (after a save here, and in tests). */
export function forgetShortLinksCache() {
  globalForLinks.ihearShortLinksCache = null;
  globalForLinks.ihearShortLinksFailedAt = null;
}

function activity(input: UpdateInput, previous: ShortLinksRecord, next: ShortLinksRecord): AdminActivity {
  return {
    id: randomUUID(), actorEmail: input.updatedBy, actorRole: input.updatedByRole,
    action: "short_links.updated", entityType: "short_link", entityId: SHORT_LINKS_KEY,
    changedFields: shortLinksChangedFields(previous.config, next.config), entityStatus: "published",
    entityVersion: next.recordVersion, createdAt: next.updatedAt,
  };
}

async function withLocalLock<T>(operation: () => Promise<T>): Promise<T> {
  await mkdir(path.dirname(localPath), { recursive: true });
  const lockPath = `${localPath}.lock`;
  let lock: Awaited<ReturnType<typeof open>> | undefined;
  for (let attempt = 0; attempt < 100; attempt++) {
    try { lock = await open(lockPath, "wx"); break; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      await delay(20);
    }
  }
  if (!lock) throw new ShortLinksUnavailableError();
  try { return await operation(); }
  finally { await lock.close(); await unlink(lockPath); }
}

async function updateLocal(input: UpdateInput) {
  if (hosted) throw new ShortLinksUnavailableError();
  const queues = globalForLinks.ihearShortLinksQueues ??= new Map();
  const previous = queues.get(localPath) || Promise.resolve();
  const operation = previous.catch(() => undefined).then(() => withLocalLock(async () => {
    const document = await readLocalDocument();
    if (document.record.recordVersion !== input.expectedVersion) throw new ShortLinksConflictError();
    if (document.record.recordVersion === SHORT_LINKS_MAX_RECORD_VERSION) throw new ShortLinksUnavailableError();
    const next: ShortLinksRecord = {
      config: input.config, recordVersion: document.record.recordVersion + 1,
      updatedAt: new Date().toISOString(), updatedBy: input.updatedBy,
    };
    const updated = { record: next, activity: [...document.activity, activity(input, document.record, next)] };
    const temporary = `${localPath}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(updated), { encoding: "utf8", flag: "wx" });
      await rename(temporary, localPath);
    } finally { await unlink(temporary).catch(() => undefined); }
    return next;
  }));
  queues.set(localPath, operation);
  try { return await operation; }
  finally { if (queues.get(localPath) === operation) queues.delete(localPath); }
}

export async function updateShortLinks(input: UpdateInput): Promise<ShortLinksRecord> {
  const config = parseShortLinksConfig(input.config, { forSave: true, siteHosts: input.siteHosts });
  if (!validVersion(input.expectedVersion)) throw new ShortLinksValidationError("Reload the page before saving.", "expectedVersion");
  if (typeof input.updatedBy !== "string" || !input.updatedBy.trim() || shortLinksCharacterCount(input.updatedBy) > 320
    || (input.updatedByRole !== "owner" && input.updatedByRole !== "editor")) {
    throw new ShortLinksValidationError("An effective administrator identity is required.", "updatedBy");
  }
  const write = { ...input, config };
  try {
    const sql = sqlClient();
    const saved = !sql ? await updateLocal(write) : await sql.begin(async transaction => {
      const [before] = await transaction<SettingsRow[]>`
        SELECT value, record_version, updated_at, updated_by
        FROM public.site_settings WHERE key = ${SHORT_LINKS_KEY} FOR UPDATE
      `;
      const previous = fromRow(before);
      if (previous.recordVersion === SHORT_LINKS_MAX_RECORD_VERSION) throw new ShortLinksUnavailableError();
      const [row] = await transaction<SettingsRow[]>`
        UPDATE public.site_settings
        SET value = ${JSON.stringify(config)}, record_version = record_version + 1,
            updated_at = clock_timestamp(), updated_by = ${input.updatedBy}
        WHERE key = ${SHORT_LINKS_KEY} AND record_version = ${input.expectedVersion}
        RETURNING value, record_version, updated_at, updated_by
      `;
      // Inside the transaction, so the settings statement trigger's revision rolls back too.
      if (!row) throw new ShortLinksConflictError();
      const next = fromRow(row);
      const entry = activity(write, previous, next);
      await transaction`
        INSERT INTO public.admin_activity_log
          (id, actor_email, actor_role, action, entity_type, entity_id, changed_fields, entity_status, entity_version, created_at)
        VALUES (${entry.id}, ${entry.actorEmail}, ${entry.actorRole}, ${entry.action}, ${entry.entityType},
          ${entry.entityId}, ${entry.changedFields}, ${entry.entityStatus}, ${entry.entityVersion}, ${entry.createdAt})
      `;
      return next;
    });
    // This instance answers visitors with the saved document at once; others within SHORT_LINKS_CACHE_MS.
    globalForLinks.ihearShortLinksCache = { config: saved.config, readAt: Date.now() };
    globalForLinks.ihearShortLinksFailedAt = null;
    return saved;
  } catch (error) {
    if (error instanceof ShortLinksConflictError || error instanceof ShortLinksValidationError || error instanceof ShortLinksUnavailableError) throw error;
    throw new ShortLinksUnavailableError();
  }
}
