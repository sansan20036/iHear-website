// Short links on PostgreSQL (2026-12-10): the draft db/short-links/033_short_links.sql on top of
// today's production structure (migrations up to 030, the room channel's 031, the recording watch's
// 032), the store's saves and audit entries, and the down file, on a localhost-only disposable
// PostgreSQL. It never loads .env, never uses an inherited database address and never reaches a
// hosted database. Synthetic data only.
//
//   SHORT_LINKS_PG=1 npx vitest run tests/short-links-postgres.test.mjs
// starts postgres:17-alpine in Docker (the image must be on this computer already: it is never
// pulled here) on a random localhost port, and removes it afterwards. Without Docker:
//   SHORT_LINKS_PG_URL=postgres://user:password@127.0.0.1:<port>/<database>
// an EMPTY database of your own on this computer (anything else is refused). The test and the store
// take turns on one connection, so a server that takes only one at a time (PGlite) works too.
// Without either, the file says so and does nothing.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { SHORT_LINKS_KEY, builtinShortLinks } from "../lib/short-links-types";

const viaDocker = process.env.SHORT_LINKS_PG === "1";
const givenUrl = process.env.SHORT_LINKS_PG_URL || "";
const file = name => readFileSync(path.join("db", ...name.split("/")), "utf8");
const up = file("short-links/033_short_links.sql");
const down = file("short-links/033_short_links.down.sql");
const CONSTRAINTS = ["admin_activity_log_entity_type_check", "site_settings_value_length"];

describe.skipIf(!viaDocker && !givenUrl)("short links on PostgreSQL", () => {
  const container = `ihear-short-links-${randomUUID()}`;
  const password = "isolated-short-links-test-only";
  const docker = args => execFileSync("docker", args, { encoding: "utf8", windowsHide: true, timeout: 60_000, stdio: ["pipe", "pipe", "pipe"] }).trim();
  let url = "", started = false, sql = null, store = null;
  const connect = () => postgres(url, { ssl: false, max: 1, prepare: false, connect_timeout: 5, idle_timeout: 5, onnotice: () => {} });
  const apply = text => sql.begin(tx => tx.unsafe(text));
  const definitions = async () => Object.fromEntries((await sql`
    SELECT con.conname, pg_get_constraintdef(con.oid) AS definition FROM pg_constraint con
    WHERE con.conname IN ${sql(CONSTRAINTS)} ORDER BY 1`).map(row => [row.conname, row.definition]));
  const row = async () => (await sql`SELECT key, value, record_version, updated_by, updated_at FROM public.site_settings WHERE key = ${SHORT_LINKS_KEY}`).map(item => ({ ...item }))[0];
  const otherState = async () => ({
    tables: (await sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`).map(item => item.table_name),
    settings: (await sql`SELECT key, value, record_version, updated_at, updated_by FROM public.site_settings WHERE key <> ${SHORT_LINKS_KEY} ORDER BY key`).map(item => ({ ...item })),
    activity: Number((await sql`SELECT count(*) AS count FROM public.admin_activity_log WHERE entity_type <> 'short_link'`)[0].count),
  });
  const revision = async () => Number((await sql`SELECT revision FROM public.site_content_revisions WHERE scope = 'theme'`)[0].revision);
  // The store opens its own connection: the test lets go of its own first, and takes it back after.
  const withStore = async action => {
    await sql.end({ timeout: 5 });
    try { return await action(store); }
    finally {
      await globalThis.ihearShortLinksSql?.end({ timeout: 5 }).catch(() => undefined);
      delete globalThis.ihearShortLinksSql;
      store.forgetShortLinksCache();
      sql = connect();
    }
  };
  let before = null;

  beforeAll(async () => {
    if (viaDocker) {
      docker(["run", "--detach", "--pull=never", "--name", container, "--label", "ihear-test=short-links", "-p", "127.0.0.1::5432", "-e", `POSTGRES_PASSWORD=${password}`, "postgres:17-alpine"]);
      started = true;
      const port = docker(["port", container, "5432/tcp"]).match(/^127\.0\.0\.1:(\d+)$/m)?.[1];
      if (!port) throw new Error("Expected a localhost-only PostgreSQL port");
      url = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`;
    } else {
      const given = new URL(givenUrl);
      if (!["127.0.0.1", "localhost", "[::1]"].includes(given.hostname)) throw new Error("SHORT_LINKS_PG_URL must be a database on this computer");
      url = givenUrl;
    }
    sql = connect();
    let ready = false;
    for (let attempt = 0; attempt < 60 && !ready; attempt += 1) {
      try { await sql`SELECT 1`; ready = true; } catch { await new Promise(resolve => { setTimeout(resolve, 500); }); }
    }
    if (!ready) throw new Error("The disposable PostgreSQL did not become ready");
    const [{ tables }] = await sql`SELECT count(*)::int AS tables FROM information_schema.tables WHERE table_schema = 'public'`;
    if (tables !== 0) throw new Error("The database is not empty: this test only builds its own");
    // Today's production structure: every migration up to 030, then the room channel's 031 and the recording watch's 032.
    const migrations = readdirSync(path.join("db", "migrations")).filter(name => /^\d+_[a-z0-9_]+\.sql$/i.test(name)).sort();
    expect(migrations.at(-1).split("_", 1)[0]).toBe("030");
    expect(readdirSync(path.join("db", "migrations")).some(name => /^03[1-9]_/.test(name)), "the drafts are not among the migrations the runner applies").toBe(false);
    for (const name of migrations) await apply(file(`migrations/${name}`));
    await apply(file("room-channel/031_classroom_room_channel.sql"));
    await apply(file("recording-watch/032_classroom_recording_watch.sql"));
    // An unrelated audit entry and setting that nothing here may touch.
    await sql`INSERT INTO public.admin_activity_log (id, actor_email, actor_role, action, entity_type, entity_id)
      VALUES (${randomUUID()}, 'owner@example.test', 'owner', 'calendar.events.updated', 'calendar', 'home_calendar_v1')`;
    before = { definitions: await definitions(), state: await otherState(), revision: await revision() };
    vi.stubEnv("POSTGRES_URL", url);
    vi.stubEnv("DATABASE_URL", "");
    vi.stubEnv("POSTGRES_SSL", "disable");
    vi.stubEnv("IHEAR_FORCE_FILE_STORE", "");
    for (const key of ["VERCEL", "NETLIFY", "CONTEXT"]) vi.stubEnv(key, "");
    vi.resetModules();
    store = await import("../lib/short-links-store");
    store.forgetShortLinksCache();
  }, 180_000);

  afterAll(async () => {
    await sql?.end({ timeout: 5 }).catch(() => undefined);
    await globalThis.ihearShortLinksSql?.end({ timeout: 5 }).catch(() => undefined);
    delete globalThis.ihearShortLinksSql;
    vi.unstubAllEnvs();
    if (started) { try { docker(["rm", "--force", "--volumes", container]); } catch { /* reported by the leftover listing */ } }
  });

  test("before 033: the store says not set up; visitors still get the built-in /reflection", async () => {
    expect(await row()).toBeUndefined();
    await withStore(async current => {
      await expect(current.readShortLinks()).rejects.toBeInstanceOf(current.ShortLinksNotInstalledError);
      expect(await current.readShortLinksForVisitors()).toEqual(builtinShortLinks());
      await expect(current.updateShortLinks({ config: builtinShortLinks(), expectedVersion: 1, updatedBy: "owner@example.test", updatedByRole: "owner" }))
        .rejects.toBeInstanceOf(current.ShortLinksNotInstalledError);
    });
  });

  test("033 is all or nothing even outside a transaction: a failure half-way keeps both checks and adds no row", async () => {
    // An audit row 033's check would refuse makes its second step fail after the first one ran.
    await sql.begin(async tx => {
      await tx.unsafe("ALTER TABLE public.admin_activity_log DROP CONSTRAINT admin_activity_log_entity_type_check");
      await tx`INSERT INTO public.admin_activity_log (id, actor_email, actor_role, action, entity_type, entity_id)
        VALUES (${randomUUID()}, 'owner@example.test', 'owner', 'legacy.updated', 'legacy', 'legacy')`;
    });
    try {
      await expect(sql.unsafe(up)).rejects.toMatchObject({ code: "23514" });
      expect((await definitions()).site_settings_value_length).toBe(before.definitions.site_settings_value_length);
      expect(await row()).toBeUndefined();
    } finally {
      await sql.begin(async tx => {
        await tx`DELETE FROM public.admin_activity_log WHERE entity_type = 'legacy'`;
        await tx.unsafe(`ALTER TABLE public.admin_activity_log ADD CONSTRAINT admin_activity_log_entity_type_check ${before.definitions.admin_activity_log_entity_type_check}`);
      });
    }
    expect(await definitions()).toEqual(before.definitions);
  });

  test("033 adds one row and widens two checks, touches nothing else, and a rerun changes nothing", async () => {
    await apply(up);
    const seeded = await row();
    expect(seeded).toMatchObject({ record_version: 1, updated_by: "migration-033" });
    expect(JSON.parse(seeded.value)).toEqual(builtinShortLinks());
    const after = await definitions();
    expect(after.site_settings_value_length).toContain("'short_links_v1'::text) THEN 300000");
    expect(after.admin_activity_log_entity_type_check).toContain("'short_link'::text");
    // Exactly one more key in the value check and one more type in the audit check.
    expect(after.site_settings_value_length.replace(/WHEN \(key = 'short_links_v1'::text\) THEN 300000\s*/, "")).toBe(before.definitions.site_settings_value_length);
    expect(after.admin_activity_log_entity_type_check.replace(", 'short_link'::text", "")).toBe(before.definitions.admin_activity_log_entity_type_check);
    expect(await otherState()).toEqual(before.state);
    // The settings trigger counts one change for the new row (pages re-read their settings), like 027's seed.
    expect(await revision()).toBe(before.revision + 1);
    await apply(up);
    expect(await row()).toEqual(seeded);
    expect(await definitions()).toEqual(after);
    expect(await revision()).toBe(before.revision + 1);
  });

  test("the store reads the seed, saves with a version check and an audit entry in the same transaction", async () => {
    const reflection = builtinShortLinks().entries[0];
    const added = { id: "entry-pg-00000001", slug: "class-a", mode: "collection", target: "", title: "Class A", description: "Week by week", enabled: true,
      links: [{ id: "link-pg-00000001", slug: "week-1", title: "Week 1", kind: "homework", target: "https://example.org/hw1", description: "", enabled: true, listed: true }] };
    await withStore(async current => {
      expect(await current.readShortLinks()).toMatchObject({ config: builtinShortLinks(), recordVersion: 1, updatedBy: "migration-033" });
      const saved = await current.updateShortLinks({ config: { schemaVersion: 1, entries: [reflection, added] }, expectedVersion: 1, updatedBy: "owner@example.test", updatedByRole: "owner" });
      expect(saved).toMatchObject({ recordVersion: 2, updatedBy: "owner@example.test" });
      await expect(current.updateShortLinks({ config: { schemaVersion: 1, entries: [reflection] }, expectedVersion: 1, updatedBy: "owner@example.test", updatedByRole: "owner" }))
        .rejects.toBeInstanceOf(current.ShortLinksConflictError);
      await expect(current.updateShortLinks({ config: { schemaVersion: 1, entries: [{ ...added, slug: "admin" }] }, expectedVersion: 2, updatedBy: "owner@example.test", updatedByRole: "owner" }))
        .rejects.toMatchObject({ code: "reserved" });
      expect((await current.readShortLinksForVisitors()).entries.map(item => item.slug)).toEqual(["class-a", "reflection"]);
    });
    expect((await row()).record_version).toBe(2);
    const audits = (await sql`SELECT actor_email, actor_role, action, entity_type, entity_id, changed_fields, entity_status, entity_version
      FROM public.admin_activity_log WHERE entity_type = 'short_link'`).map(item => ({ ...item }));
    expect(audits).toEqual([{ actor_email: "owner@example.test", actor_role: "owner", action: "short_links.updated", entity_type: "short_link",
      entity_id: SHORT_LINKS_KEY, changed_fields: ["class-a.created", "class-a/week-1.created", "class-a/week-1.target example.org"], entity_status: "published", entity_version: 2 }]);
    // A rerun of 033 never overwrites saved links.
    await apply(up);
    expect((await row()).record_version).toBe(2);
  });

  test("value limits: 300,000 characters for the short links; the other keys keep theirs", async () => {
    const attempt = async (key, length) => {
      try {
        await sql.begin(async tx => {
          await tx`INSERT INTO public.site_settings (key, value, record_version, updated_by) VALUES (${key}, ${"x".repeat(length)}, 1, 'test')
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
          throw new Error("rollback");
        });
      } catch (error) { return error.message === "rollback" ? "ok" : error.constraint_name; }
    };
    expect(await attempt(SHORT_LINKS_KEY, 300_000)).toBe("ok");
    expect(await attempt(SHORT_LINKS_KEY, 300_001)).toBe("site_settings_value_length");
    expect(await attempt("home_calendar_v1", 400_000)).toBe("ok");
    expect(await attempt("limit_probe", 500)).toBe("ok");
    expect(await attempt("limit_probe", 501)).toBe("site_settings_value_length");
    expect((await row()).record_version).toBe(2);
  });

  test("the down file: refuses saved links unless told, keeps audit history, restores the checks, and 033 applies again", async () => {
    await expect(apply(down)).rejects.toThrow(/save the row first/);
    expect((await row()).record_version).toBe(2);
    const notices = [];
    const listening = postgres(url, { ssl: false, max: 1, prepare: false, connect_timeout: 5, onnotice: notice => notices.push(notice.message) });
    await sql.end({ timeout: 5 });
    try {
      await listening.begin(async tx => { await tx.unsafe("SET LOCAL ihear.short_links_down_confirmed = 'yes'"); await tx.unsafe(down); });
    } finally { await listening.end({ timeout: 5 }); sql = connect(); }
    expect(notices.join(" ")).toMatch(/kept short_link .* 1 audit entries/);
    expect(await row()).toBeUndefined();
    const kept = await definitions();
    expect(kept.site_settings_value_length).toBe(before.definitions.site_settings_value_length);
    expect(kept.admin_activity_log_entity_type_check).toContain("'short_link'::text");
    expect(Number((await sql`SELECT count(*) AS count FROM public.admin_activity_log WHERE entity_type = 'short_link'`)[0].count)).toBe(1);
    // Without short_link history (a database that never saved any), everything is as before 033.
    await sql`DELETE FROM public.admin_activity_log WHERE entity_type = 'short_link'`;
    await apply(down);
    expect(await definitions()).toEqual(before.definitions);
    expect((await otherState()).tables).toEqual(before.state.tables);
    // And forward again.
    await apply(up);
    expect(JSON.parse((await row()).value)).toEqual(builtinShortLinks());
    expect((await row()).record_version).toBe(1);
  });

  test("a document deleted by hand: administrators are told, visitors keep /reflection", async () => {
    await sql`DELETE FROM public.site_settings WHERE key = ${SHORT_LINKS_KEY}`;
    await withStore(async current => {
      await expect(current.readShortLinks()).rejects.toBeInstanceOf(current.ShortLinksNotInstalledError);
      expect((await current.readShortLinksForVisitors()).entries.map(item => item.slug)).toEqual(["reflection"]);
    });
    await apply(up);
  });
});
