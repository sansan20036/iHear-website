import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

const read = async (path) => (await readFile(new URL(`../${path}`, import.meta.url), "utf8")).replace(/\r\n?/g, "\n");

describe("production operations configuration", () => {
  it("permits same-origin Academy embedding only on the exact editor route", async () => {
    const { headers: rules } = JSON.parse(await read("vercel.json"));
    expect(rules.map(rule => rule.source)).toEqual(["/(.*)", "/admin/media", "/admin/academy", "/classroom/:lessonId", "/classroom/b/:blockId"]);
    const headerMap = rule => Object.fromEntries(rule.headers.map(header => [header.key.toLowerCase(), header.value]));
    const defaults = headerMap(rules[0]);
    expect(defaults["x-frame-options"]).toBe("DENY");
    expect(defaults["content-security-policy"]).toContain("frame-ancestors 'none';");
    const media = headerMap(rules[1]);
    const academy = headerMap(rules[2]);
    expect(Object.keys(academy).sort()).toEqual(["content-security-policy", "x-frame-options"]);
    expect(academy).toEqual(media);
    expect(academy["x-frame-options"]).toBe("SAMEORIGIN");
    expect(academy["content-security-policy"]).toBe(defaults["content-security-policy"].replace("frame-ancestors 'none';", "frame-ancestors 'self';"));
    // The exact-route exception cannot enable framing on other admin or public pages.
    for (const route of ["/", "/academy/courses", "/academy/courses/zh", "/admin", "/admin/academy/other", "/admin/accounts", "/api/auth/signin"]) {
      expect(rules.slice(1).some(rule => rule.source === route)).toBe(false);
    }
  });

  // Vercel applies a later matching rule's header over an earlier one (seen live on /admin/media,
  // 2026-10-30), so only the classroom page gets camera, microphone and screen sharing, for itself
  // and Tencent's classroom frame; every other page keeps them off, and nothing may frame it.
  it("allows camera, microphone and the two classroom vendors only on the classroom page", async () => {
    const { headers: rules } = JSON.parse(await read("vercel.json"));
    const headerMap = rule => Object.fromEntries(rule.headers.map(header => [header.key.toLowerCase(), header.value]));
    const defaults = headerMap(rules[0]);
    expect(defaults["permissions-policy"]).toBe("camera=(), microphone=(), geolocation=(), payment=()");
    const others = rules.slice(0, -2).map(headerMap);
    expect(others.every(rule => !/camera=\(self|tencentclass|zoom\.us/.test(`${rule["permissions-policy"] ?? ""} ${rule["content-security-policy"] ?? ""}`))).toBe(true);
    const classroom = rules.at(-2);
    expect(classroom.source).toBe("/classroom/:lessonId");
    // P3-Multi (2026-11-09): a block's page (/classroom/b/<id>, two segments, which the one-segment
    // rule above does not match) shows the same classroom, so it gets exactly the same two headers;
    // its manage console (/classroom/b/<id>/manage) has no camera and keeps the defaults.
    const block = rules.at(-1);
    expect(block.source).toBe("/classroom/b/:blockId");
    expect(block.headers).toEqual(classroom.headers);
    const room = headerMap(classroom);
    expect(Object.keys(room).sort()).toEqual(["content-security-policy", "permissions-policy"]);
    const tencent = '"https://www.tencentclass.com"';
    for (const feature of ["camera", "microphone", "display-capture", "fullscreen", "clipboard-read", "clipboard-write"]) {
      expect(room["permissions-policy"]).toContain(`${feature}=(self ${tencent})`);
    }
    expect(room["permissions-policy"]).toContain("geolocation=(), payment=()");
    const csp = Object.fromEntries(room["content-security-policy"].split("; ").map(part => [part.split(" ")[0], part]));
    expect(csp["frame-ancestors"]).toBe("frame-ancestors 'none'");
    expect(csp["frame-src"]).toBe("frame-src 'self' https://www.tencentclass.com");
    // Zoom's whiteboard loads its script and stylesheet from the account's regional Zoom host (seen in
    // the real trial: https://<region>.zoom.us/web_client_whiteboard/...), so Zoom's own domains are allowed.
    expect(csp["script-src"]).toBe("script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob: https://source.zoom.us https://*.zoom.us");
    expect(csp["worker-src"]).toBe("worker-src 'self' blob: https://source.zoom.us https://*.zoom.us");
    expect(csp["style-src"]).toBe("style-src 'self' 'unsafe-inline' https://*.zoom.us");
    expect(csp["font-src"]).toBe("font-src 'self' data: https://*.zoom.us");
    // Joining first calls https://zoom.us/wc/lsdk, which *.zoom.us does not cover (seen with the real package);
    // the whiteboard then fetches blob: addresses the page made itself (seen in the real trial).
    expect(csp["connect-src"]).toBe("connect-src 'self' blob: https://zoom.us https://*.zoom.us wss://*.zoom.us");
    expect(csp["media-src"]).toBe("media-src 'self' blob: mediastream:");
  });

  it("runs the functions in one region, Tokyo, beside the database (P3 test branch, 2026-11-25)", async () => {
    // Vercel Hobby allows one function region per deployment; the database is in Tokyo (ap-northeast-1).
    // Measured on the P3 Preview in iad1 (the default): one database query 430 ms from Taiwan, the room
    // channel 3-6 s from drawn to seen. Production keeps its own commit (no region, iad1) until R1 is decided.
    const vercel = JSON.parse(await read("vercel.json"));
    expect(vercel.regions).toEqual(["hnd1"]);
  });

  it("does not bypass current-data page routes with legacy static HTML rewrites", async () => {
    const vercel = JSON.parse(await read("vercel.json"));
    expect((vercel.rewrites || []).filter(rule => /\.html(?:$|\?)/.test(rule.destination))).toEqual([]);
    const nextConfig = (await import("../next.config.mjs")).default;
    // Course pages are request-time routes that read the published Academy
    // content; no rewrite may serve their template HTML directly.
    expect(nextConfig.rewrites ? await nextConfig.rewrites() : []).toEqual([]);
    expect(nextConfig.outputFileTracingIncludes["/academy/courses"]).toEqual(["./.private/academy/index.html"]);
    expect(nextConfig.outputFileTracingIncludes["/academy/courses/zh"]).toEqual(["./.private/academy/zh/index.html"]);
    expect(nextConfig.outputFileTracingIncludes["/api/academy-content/preview"]).toEqual(["./.private/academy/index.html", "./.private/academy/zh/index.html"]);
    const redirects = await nextConfig.redirects();
    expect(redirects).toContainEqual({ source: "/about.html", destination: "/about", permanent: true });
    expect(redirects).toContainEqual({ source: "/academy/en", destination: "/academy/courses?entry=official", permanent: false });
    expect(redirects).toContainEqual({ source: "/academy/courses/index.html", destination: "/academy/courses?entry=official", permanent: true });
    expect(redirects).toContainEqual({ source: "/academy/courses/zh/index.html", destination: "/academy/courses/zh?entry=official", permanent: true });
    expect(redirects.some(rule => rule.source === "/academy/courses" || rule.source === "/academy/courses/zh")).toBe(false);
  });

  // 2026-12-09: ihearus.org/reflection forwards to the tutors' lesson-reflection form (a Google Apps Script web
  // app iHear owns). Temporary on purpose, so a changed form address is never stuck in a browser.
  // 2026-12-10: it is a short link now (/admin/links); the next.config.mjs rule is gone, because a rule
  // there would answer before the short link is read. Built in for when the database row is missing.
  it("forwards /reflection to the tutors' reflection form through the short links, and not for good", async () => {
    const REFLECTION = "https://script.google.com/macros/s/AKfycbzB2jrVcUq8sMGL2YQtCZn5iO780tAPCsOZM-g4R9t4_mdPXzXV4MQSBad5zeoYR3nh/exec";
    const nextConfig = (await import("../next.config.mjs")).default;
    expect((await nextConfig.redirects()).filter(rule => /reflection/i.test(rule.source))).toEqual([]);
    const { REFLECTION_FORM_URL, builtinShortLinks, resolveShortLink } = await import("../lib/short-links-types");
    expect(REFLECTION_FORM_URL).toBe(REFLECTION);
    expect(resolveShortLink(builtinShortLinks(), ["reflection"])).toEqual({ kind: "redirect", target: REFLECTION });
    // The draft migration seeds exactly the built-in document.
    const seed = /VALUES \(\s*'short_links_v1',\s*'([^']+)'/.exec(await read("db/short-links/033_short_links.sql"))?.[1];
    expect(JSON.parse(seed)).toEqual(builtinShortLinks());
    // A temporary redirect (307), never a permanent one.
    expect(await read("lib/short-links-public.ts")).toMatch(/status: 307/);
  });
  it("makes the database audit look up every table it expects", async () => {
    const audit = await read("scripts/audit-database.mjs");
    const query = audit.match(/const tables = await sql`([\s\S]*?)`;/)?.[1] ?? "";
    // A second, hand-kept list once left out resource_links, so the audit could never report healthy.
    expect(query).toContain("table_name IN ${sql(expectedTables)}");
    expect(audit.match(/const expectedTables = \[([\s\S]*?)\];/)?.[1]).toContain('"resource_links"');
  });

  it("audits each image's widths against the ones the site generates for its slot", async () => {
    const audit = await read("scripts/audit-database.mjs");
    const storage = await read("lib/site-media-storage.ts");
    // Team avatars are stored at 480 and 800 only; requiring three variants once flagged every one of them.
    expect(storage).toContain('return slot.startsWith("team.") && slot.endsWith(".avatar")\n    ? [480, 800]\n    : [480, 800, 1200];');
    expect(audit).toContain("WHEN starts_with(asset.slot, 'team.') AND right(asset.slot, 7) = '.avatar' THEN ARRAY[480, 800]");
    expect(audit).toContain("ELSE ARRAY[480, 800, 1200]");
    expect(audit).not.toContain("WHERE variant.slot = asset.slot) <> 3");
  });

  it("keeps health checks uncached and responses free of database details", async () => {
    const route = await read("app/api/health/route.ts");
    expect(route).toContain('"Vercel-CDN-Cache-Control": "no-store"');
    expect(route).toContain('"Cache-Control": "private, no-store, max-age=0"');
    expect(route).not.toContain("databaseUrl");
    expect(route).not.toContain("POSTGRES_URL");
  });

  // 2026-11-29 (the user: try Sentry for errors, the free plan, their own account): error reports
  // are optional and light. Vercel logs stay the first place to look. No Sentry package for
  // Next.js or for the server (either would grow every function): the browser package alone, on
  // classroom pages alone. Off without NEXT_PUBLIC_SENTRY_DSN.
  it("keeps Vercel logs first and error reports optional, without a Sentry server package", async () => {
    const packageJson = await read("package.json");
    const runbook = await read("docs/operations.md");
    expect(packageJson).not.toContain("@sentry/nextjs");
    expect(packageJson).not.toContain("@sentry/node");
    expect(runbook).toContain("Vercel Runtime Logs");
    expect(runbook).toContain("NEXT_PUBLIC_SENTRY_DSN");
    expect(runbook).toContain("/api/error-report");
  });

  it("uploads only encrypted daily and weekly backup payloads", async () => {
    for (const workflowPath of [
      ".github/workflows/daily-application-backup.yml",
      ".github/workflows/weekly-postgres-backup.yml",
    ]) {
      const workflow = await read(workflowPath);
      expect(workflow).toContain("permissions:\n  contents: read");
      expect(workflow).toContain("openssl enc -aes-256-cbc");
      expect(workflow).toMatch(/path: \|\r?\n\s+[^\n]*\*\.enc\r?\n\s+[^\n]*SHA256SUMS/);
      expect(workflow).not.toMatch(/path: \|[\s\S]{0,160}\.(json|dump)(?:\r?\n|$)/);
    }
  });

  it("pins the backup installer to the Node and npm versions used by the lockfile", async () => {
    const workflow = await read(".github/workflows/daily-application-backup.yml");
    expect(workflow).toContain("actions/checkout@v7");
    expect(workflow).toContain("actions/setup-node@v7");
    expect(workflow).toContain("node-version: 24.11.1");
    expect(workflow).toContain("npm install --global npm@11.6.2");
    expect(workflow).toContain("actions/upload-artifact@v7");
  });

  it("keeps routine backup reads separate from restore writes", async () => {
    const daily = await read(".github/workflows/daily-application-backup.yml");
    const weekly = await read(".github/workflows/weekly-postgres-backup.yml");
    const drill = await read(".github/workflows/monthly-restore-drill.yml");

    expect(daily).toContain("npm run db:verify-backup-file");
    expect(daily).not.toContain("npm run db:verify-backup\n");
    expect(weekly).toContain("pg_dump");
    expect(drill).toContain("pg_restore --host=127.0.0.1 --port=55432");
    expect(drill).toContain("--clean --if-exists --exit-on-error");
    expect(drill).not.toMatch(/pg_restore[^\n]*BACKUP_DATABASE_URL/);
    expect(drill).toContain("services:\n      restore-postgres:");
    expect(weekly).toContain("retention-days: 90");
    expect(drill).toContain("retention-days: 90");
  });

  it("monitors Production externally and manages a single recoverable incident", async () => {
    const workflow = await read(".github/workflows/production-uptime.yml");
    expect(workflow).toContain('cron: "17 * * * *"');
    expect(workflow).toContain("https://www.ihearus.org/api/health");
    expect(workflow).toContain("https://www.ihearus.org/");
    expect(workflow).toContain("issues: write");
    expect(workflow).toContain("for attempt in 1 2 3");
    expect(workflow).toContain('gh issue create --title "Production uptime alert"');
    expect(workflow).toContain('gh issue close "$issue_number" --reason completed');
  });

  it("keeps Hero media recoverable and deploys its self-hosted compressor", async () => {
    const backup = await read("scripts/backup-database.mjs");
    const verifier = await read("scripts/verify-backup-file.mjs");
    const restoreVerifier = await read("scripts/verify-backup.mjs");
    const drill = await read(".github/workflows/monthly-restore-drill.yml");
    const migration = await read("db/migrations/011_site_media_assets.sql");
    const publicBuild = await read("scripts/prepare-public.mjs");
    const ci = await read(".github/workflows/ci.yml");
    const mediaApi = await read("lib/site-media-api.ts");
    const nextConfig = await read("next.config.mjs");
    const packageJson = await read("package.json");

    expect(backup).toContain("site_media_assets: siteMediaAssets");
    expect(backup).toContain("site_media_variants: siteMediaVariants");
    expect(verifier).toContain("[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]");
    expect(backup).toContain("resource_links: resourceLinks");
    expect(verifier).toContain('required.push("resource_links")');
    expect(restoreVerifier).toContain("INSERT INTO resource_links");
    expect(verifier).toContain('backup.payload.version >= 4 ? "011"');
    expect(restoreVerifier).toContain("site_media_assets: siteMediaAssets.length");
    expect(restoreVerifier).toContain("INSERT INTO site_media_variants");
    expect(drill).toContain("to_regclass('public.site_media_assets')");
    expect(drill).toContain("version = '011'");
    expect(migration).toContain("ENABLE ROW LEVEL SECURITY");
    expect(migration).toContain("site_media_assets_live_revision");
    expect(publicBuild).toContain('"browser-image-compression.js"');
    expect(publicBuild).toContain('"selfie_segmentation.tflite"');
    expect(publicBuild).toContain("avatar-background-removal.js");
    expect(ci).toContain("Verify sharp on Linux");
    expect(ci).toContain(".webp().toBuffer()");
    expect(ci).toContain("test -s public/assets/vendor/browser-image-compression.js");
    expect(ci).toContain("test -s public/assets/vendor/avatar-segmentation/selfie_segmentation.tflite");
    expect(mediaApi).toContain('from "./site-media-errors"');
    expect(mediaApi).not.toContain('from "./site-media-image"');
    expect(nextConfig).toContain('"/api/site-media/[slot]": ["./node_modules/@img/**/*"]');
    expect(packageJson).toContain('"@img/sharp-libvips-linux-x64": "1.3.4"');
    expect(packageJson).toContain('"@img/sharp-linux-x64": "0.35.5"');
    expect(packageJson).toContain('"@img/sharp-wasm32": "0.35.5"');
  });

  it("keeps the site theme accessible, recoverable, and flash-free on every page", async () => {
    const migration = await read("db/migrations/012_site_theme.sql");
    const backup = await read("scripts/backup-database.mjs");
    const verifier = await read("scripts/verify-backup-file.mjs");
    const restore = await read("scripts/verify-backup.mjs");
    const audit = await read("scripts/audit-database.mjs");
    const build = await read("scripts/prepare-public.mjs");
    const layout = await read("app/layout.tsx");
    const headers = await read("vercel.json");
    const workflow = await read(".github/workflows/monthly-restore-drill.yml");

    expect(migration).toContain("CREATE TABLE IF NOT EXISTS public.site_settings");
    expect(migration).toContain("site_settings_theme_allowed");
    expect(migration).toContain("site_settings_live_revision");
    expect(backup).toContain("site_settings: siteSettings");
    expect(verifier).toContain('backup.payload.version >= 5 ? "012"');
    expect(restore).toContain("INSERT INTO site_settings");
    expect(audit).toContain('"site_settings_live_revision"');
    expect(audit).toContain("('content', 'impact', 'team', 'theme', 'layout')");
    expect(workflow).toContain("version = '012'");
    expect(workflow).toContain("site_settings");
    expect(build).toContain("verifyThemeBuild");
    expect(build).toContain("Prepared ${htmlFiles.length} HTML pages");
    expect(layout).toContain('data-theme="warm"');
    expect(layout).toContain('src="/api/site-theme/bootstrap"');
    expect(headers).toContain("form-action 'self' https://accounts.google.com;");
    expect(headers).toContain("script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:");
  });

  it("keeps semantic content and controlled layout configuration recoverable and flash-free", async () => {
    const seed = await read("db/migrations/013_content_slots_seed.sql");
    const migration = await read("db/migrations/014_site_layout_configs.sql");
    const backup = await read("scripts/backup-database.mjs");
    const verifier = await read("scripts/verify-backup-file.mjs");
    const restore = await read("scripts/verify-backup.mjs");
    const audit = await read("scripts/audit-database.mjs");
    const build = await read("scripts/prepare-public.mjs");
    const workflow = await read(".github/workflows/monthly-restore-drill.yml");

    expect(seed).toContain("localized_content_overrides");
    expect(seed).toContain("ON CONFLICT (page,key,locale) DO NOTHING");
    expect(migration).toContain("CREATE TABLE IF NOT EXISTS public.site_layout_configs");
    expect(migration).toContain("site_layout_configs_live_revision");
    expect(backup).toContain("site_layout_configs: siteLayoutConfigs");
    expect(verifier).toContain('backup.payload.version >= 6 ? "014"');
    expect(restore).toContain("INSERT INTO site_layout_configs");
    expect(audit).toContain('"site_layout_configs_live_revision"');
    expect(workflow).toContain("version = '014'");
    expect(build).toContain("layoutBootstrapScript");
    expect(build).toContain("content-slots.json");
  });

  it("keeps the admin console server-owned, recoverable, and auditable", async () => {
    const migration = await read("db/migrations/015_admin_console.sql");
    const backup = await read("scripts/backup-database.mjs");
    const verifier = await read("scripts/verify-backup-file.mjs");
    const restore = await read("scripts/verify-backup.mjs");
    const audit = await read("scripts/audit-database.mjs");

    expect(migration).toContain("CREATE TABLE IF NOT EXISTS public.admin_accounts");
    expect(migration).toContain("CREATE TABLE IF NOT EXISTS public.admin_activity_log");
    expect(migration).toContain("deleted_at TIMESTAMPTZ");
    expect(migration).toContain("archived_from_status TEXT");
    expect(backup).toContain("admin_accounts: adminAccounts");
    expect(backup).toContain("admin_activity_log: adminActivityLog");
    expect(verifier).toContain('backup.payload.version >= 7 ? "015"');
    expect(restore).toContain("INSERT INTO admin_accounts");
    expect(restore).toContain("INSERT INTO admin_activity_log");
    expect(audit).toContain('"admin_accounts"');
    expect(audit).toContain('"admin_activity_log"');
  });

  it("keeps translation provenance migrated, private, backed up, and auditable", async () => {
    const migration = await read("db/migrations/017_translation_workflow.sql");
    const backup = await read("scripts/backup-database.mjs");
    const verifier = await read("scripts/verify-backup-file.mjs");
    const restore = await read("scripts/verify-backup.mjs");
    const audit = await read("scripts/audit-database.mjs");

    expect(migration).toContain("CREATE TABLE IF NOT EXISTS public.localized_translation_states");
    expect(migration).toContain("protected_legacy");
    expect(migration).toContain("ENABLE ROW LEVEL SECURITY");
    expect(backup).toContain("localized_translation_states: localizedTranslationStates");
    expect(verifier).toContain('backup.payload.version >= 8 ? "017"');
    expect(restore).toContain("INSERT INTO localized_translation_states");
    expect(audit).toContain('"localized_translation_states"');
  });

  it("uses short-lived local ADC and never configures a service-account private key", async () => {
    const core = await read("lib/translation-core.ts");
    const configure = await read("scripts/configure-google-translation.mjs");
    const example = await read(".env.example");
    expect(core).toContain('mode: "local-adc"');
    expect(core).toContain("Long-lived Google service-account keys are not supported");
    expect(configure).toContain("--impersonate-service-account=");
    expect(configure).toContain("--account=");
    expect(configure).toContain("GOOGLE_CLOUD_LOCAL_ADC");
    expect(configure).not.toContain("credential.private_key");
    expect(example).toContain("GOOGLE_CLOUD_LOCAL_ADC=");
    expect(example).not.toContain("GOOGLE_CLOUD_PRIVATE_KEY=");
  });

  // P3 classroom CI (2026-11-09): every classroom PostgreSQL and browser suite runs in CI, each
  // script CI names exists, and CI reads no secret and asks only to read the repository.
  it("runs every classroom PostgreSQL and browser suite in CI, with no secrets", async () => {
    const ci = await read(".github/workflows/ci.yml");
    const { scripts } = JSON.parse(await read("package.json"));
    for (const match of ci.matchAll(/npm run ([a-z0-9:-]+)/g)) expect(scripts, match[1]).toHaveProperty(match[1]);
    const classroomSuites = Object.keys(scripts).filter(name => /^test:classroom:(.*postgres|migration|backup-v12|multi-load|browser|controls|rate-limit|multi-browser)$/.test(name));
    expect(classroomSuites.length).toBeGreaterThanOrEqual(10);
    for (const name of classroomSuites) expect(ci, name).toContain(`npm run ${name}`);
    expect(ci).toContain("node tests/classroom-auth.smoke.mjs");
    expect(ci).not.toMatch(/secrets\./);
    expect(ci).toMatch(/permissions:\r?\n  contents: read/);
    expect(ci).toMatch(/classroom-postgres:\r?\n    runs-on: ubuntu-latest/);
    expect(ci).toMatch(/classroom-browser:\r?\n    runs-on: ubuntu-latest/);
  });

  // D1 (2026-11-07): migration 028's nine classroom tables in every backup, restore and audit path,
  // checked only once 028 is recorded; the daily backup's classroom part stays off until iHear
  // confirms encryption, access and retention (H8). Run for real in tests/classroom-postgres.test.mjs.
  it("keeps the classroom tables recoverable once 028 is applied, with the daily part off until H8", async () => {
    const tables = await read("scripts/classroom-backup-tables.mjs");
    const backup = await read("scripts/backup-database.mjs");
    const verifier = await read("scripts/verify-backup-file.mjs");
    const restore = await read("scripts/verify-backup.mjs");
    const audit = await read("scripts/audit-database.mjs");
    const drill = await read(".github/workflows/monthly-restore-drill.yml");
    const daily = await read(".github/workflows/daily-application-backup.yml");
    const migration = await read("db/migrations/028_classroom_mvp.sql");
    const names = ["classroom_lessons", "classroom_participants", "classroom_consents", "classroom_staff_notices", "classroom_join_tokens",
      "classroom_events", "classroom_jobs", "classroom_recording_files", "classroom_anomalies"];
    for (const name of names) {
      expect(migration).toContain(`CREATE TABLE IF NOT EXISTS public.${name} (`);
      expect(migration).toContain(`ALTER TABLE public.${name} ENABLE ROW LEVEL SECURITY;`);
      expect(tables).toContain(`name: "${name}"`);
      expect(drill).toContain(`to_regclass('public.${name}')`);
    }
    for (const script of [backup, verifier, restore, audit]) expect(script).toContain('from "./classroom-backup-tables.mjs"');
    expect(backup).toContain('process.env.BACKUP_INCLUDE_CLASSROOM === "1"');
    expect(daily).not.toContain("BACKUP_INCLUDE_CLASSROOM");
    expect(verifier).toContain("validateClassroomBackup(tables, levels)");
    expect(verifier).toContain('backup.payload.version >= 11 ? "028"');
    expect(restore).toContain("validateClassroomBackup(tables, levels)");
    // Version 12 (P3-Multi): the blocks (029) and programs (030) by level, checked before writing,
    // never replayed into a database without that structure; the audit and drill know them too.
    expect(tables).toContain('export const CLASSROOM_LEVELS = ["028", "029", "030"];');
    expect(backup).toContain("validateClassroomBackup(classroomTables, classroomLevels);");
    expect(backup).toContain("classroomSchema: classroomLevels");
    for (const script of [verifier, restore]) expect(script).toContain("[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].includes(backup.payload?.version)");
    expect(restore).toContain("This database does not have the classroom structure the backup needs");
    expect(audit).toContain("block_student_links_not_hashed");
    expect(drill).toContain("to_jsonb(person)->>'member_id' IS NULL");
    expect(audit).toContain('migration.version === CLASSROOM_MIGRATION');
    expect(drill).toContain("WHERE version = '028'");
    expect(drill).toContain("Row level security is off on a restored classroom table");
    // The room channel (031, 2026-12-05): the drill fails on a copy that kept its rows.
    expect(drill).toContain("The room channel''s rows are in this backup (%)");
    expect(drill).toContain("ARRAY['classroom_room_channel', 'classroom_room_board_lines', 'classroom_room_board_parts', 'classroom_room_board_ops']");
    expect(drill).toContain("restored_classroom_row_counts");
  });

  // H8 is not confirmed by iHear (2026-11-07). Option 乙 (leave the classroom rows out of the full
  // dumps) has its switch, data/backup-policy.json, read by the weekly backup and the monthly drill
  // (and the manual encrypted backup, from main). It is off: until iHear approves option 2 the
  // dumps hold every row as before. Turning it on is a reviewed commit of that file.
  it("keeps the H8 option 2 switch off, and the weekly and monthly dumps follow it and nothing else", async () => {
    expect(JSON.parse(await read("data/backup-policy.json"))).toEqual({ excludeClassroomData: false });
    expect((await read(".gitignore")).split("\n")).toContain("!data/backup-policy.json");
    for (const file of [".github/workflows/weekly-postgres-backup.yml", ".github/workflows/monthly-restore-drill.yml"]) {
      const text = await read(file);
      const dumps = text.split("\n").filter(line => line.includes("pg_dump"));
      expect(dumps, file).toHaveLength(1);
      expect(dumps[0], file).toContain('--schema=public --exclude-table-data=public.api_rate_limits ${CLASSROOM_EXCLUSION:+"$CLASSROOM_EXCLUSION"} --file=');
      expect(dumps[0].replace('${CLASSROOM_EXCLUSION:+"$CLASSROOM_EXCLUSION"}', ""), file).not.toMatch(/classroom/i);
      expect(text, file).toContain('option="$(node scripts/backup-policy.mjs --pg-dump-option)"');
      expect(text, file).toContain("CLASSROOM_EXCLUSION: ${{ steps.policy.outputs.classroom_exclusion }}");
      expect(text, file).toContain("-e CLASSROOM_EXCLUSION \\");
      expect(text, file).toMatch(/does not protect classroom data/);
      // Whatever the switch says, the room channel's rows stay out (2026-12-05): no option at all stops the run.
      const guard = `test -n "$option" || { echo "The backup policy gave no option: the room channel's rows would be kept"; exit 1; }`;
      expect(text, file).toContain(guard);
      expect(text.indexOf(guard), file).toBeLessThan(text.indexOf('echo "classroom_exclusion=$option"'));
      // The policy is read after the checkout and before the dump.
      expect(text.indexOf("actions/checkout@")).toBeLessThan(text.indexOf("scripts/backup-policy.mjs"));
      expect(text.indexOf("scripts/backup-policy.mjs")).toBeLessThan(text.indexOf("pg_dump"));
    }
    expect(await read(".github/workflows/daily-application-backup.yml")).not.toContain("BACKUP_INCLUDE_CLASSROOM");
  });
});

describe("the classroom backup policy (H8 option 2)", () => {
  it("accepts only an exact true or false, and names the one pg_dump option it adds", async () => {
    const { parseBackupPolicy, pgDumpOptionFor, CLASSROOM_EXCLUSION_OPTION, ROOM_CHANNEL_EXCLUSION_OPTION } = await import("../scripts/backup-policy.mjs");
    expect(CLASSROOM_EXCLUSION_OPTION).toBe("--exclude-table-data=public.classroom_*");
    expect(ROOM_CHANNEL_EXCLUSION_OPTION).toBe("--exclude-table-data=public.classroom_room_*");
    expect(pgDumpOptionFor(parseBackupPolicy('{ "excludeClassroomData": false }'))).toBe(ROOM_CHANNEL_EXCLUSION_OPTION);
    expect(pgDumpOptionFor(parseBackupPolicy('{ "excludeClassroomData": true }'))).toBe(CLASSROOM_EXCLUSION_OPTION);
    for (const bad of ["", "{", "[]", "null", '{ "excludeClassroomData": "true" }', '{ "excludeClassroomData": 1 }', '{ "excludeClassroomData": true, "other": 1 }', '{ "exclude": true }']) {
      expect(() => parseBackupPolicy(bad), bad).toThrow(/backup-policy\.json/);
    }
  });

  // 2026-12-05: whatever the switch says, the weekly backup and the monthly drill leave out the room channel's rows.
  it("the room channel's pattern names exactly 031's four tables and no other table; the classroom pattern covers them too", async () => {
    const { readdir } = await import("node:fs/promises");
    const { CLASSROOM_EXCLUSION_OPTION, ROOM_CHANNEL_EXCLUSION_OPTION } = await import("../scripts/backup-policy.mjs");
    const created = text => [...text.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(?:public\.)?"?([a-z_][a-z0-9_]*)/gi)].map(match => match[1].toLowerCase());
    // pg_dump's pattern, as PostgreSQL reads it: * is any run of characters, the rest is literal here.
    const matches = (option, name) => new RegExp(`^${option.split("=public.")[1].replace(/\*/g, ".*")}$`).test(name);
    const channelFile = "db/room-channel/031_classroom_room_channel.sql";
    const channel = created(await read(channelFile)).sort();
    expect(channel).toEqual(["classroom_room_board_lines", "classroom_room_board_ops", "classroom_room_board_parts", "classroom_room_channel"]);
    for (const name of channel) {
      expect(matches(ROOM_CHANNEL_EXCLUSION_OPTION, name), name).toBe(true);
      expect(matches(CLASSROOM_EXCLUSION_OPTION, name), name).toBe(true);
    }
    const others = [];
    for (const file of (await readdir(new URL("../db/", import.meta.url), { recursive: true })).map(item => `db/${item.replace(/\\/g, "/")}`)) {
      if (file.endsWith(".sql") && file !== channelFile) others.push(...created(await read(file)));
    }
    expect(others.length).toBeGreaterThan(30);
    expect(others).toContain("classroom_lessons");
    expect(others.filter(name => matches(ROOM_CHANNEL_EXCLUSION_OPTION, name))).toEqual([]);
  });

  it("from the command line: the room channel's option while off, the classroom option once on, and a stop on a damaged file", async () => {
    const { spawnSync } = await import("node:child_process");
    const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const dir = await mkdtemp(path.join(tmpdir(), "ihear-policy-"));
    try {
      const run = async text => {
        const file = path.join(dir, "policy.json");
        await writeFile(file, text);
        return spawnSync(process.execPath, ["scripts/backup-policy.mjs", "--pg-dump-option", "--file", file], { encoding: "utf8" });
      };
      expect(spawnSync(process.execPath, ["scripts/backup-policy.mjs", "--pg-dump-option"], { encoding: "utf8" })).toMatchObject({ status: 0, stdout: "--exclude-table-data=public.classroom_room_*" });
      expect(await run('{ "excludeClassroomData": false }')).toMatchObject({ status: 0, stdout: "--exclude-table-data=public.classroom_room_*" });
      expect(await run('{ "excludeClassroomData": true }')).toMatchObject({ status: 0, stdout: "--exclude-table-data=public.classroom_*" });
      const damaged = await run('{ "excludeClassroomData": "yes" }');
      expect(damaged.status).toBe(1);
      expect(damaged.stdout).toBe("");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("the workflows' own pg_dump line passes the option as one quoted word only when it is set", async () => {
    const { spawnSync } = await import("node:child_process");
    const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const dir = await mkdtemp(path.join(tmpdir(), "ihear-dumpline-"));
    try {
      // A file whose name the unquoted pattern would match must not change anything.
      await writeFile(path.join(dir, "--exclude-table-data=public.classroom_x"), "");
      await writeFile(path.join(dir, "--exclude-table-data=public.classroom_room_x"), "");
      for (const file of [".github/workflows/weekly-postgres-backup.yml", ".github/workflows/monthly-restore-drill.yml"]) {
        const line = (await read(file)).split("\n").find(item => item.includes("sh -eu -c 'pg_dump "));
        const command = /sh -eu -c '(.+)'\s*$/.exec(line)[1];
        // pg_dump replaced by a function that prints each argument it gets on its own line.
        const argsOf = env => spawnSync("bash", ["-euc", `pg_dump() { printf '%s\\n' "$@"; }; ${command}`], { cwd: dir, encoding: "utf8", env: { ...process.env, BACKUP_DATABASE_URL: "postgres://user@host/db", ...env } }).stdout.trim().split("\n");
        const off = argsOf({ CLASSROOM_EXCLUSION: "" });
        const on = argsOf({ CLASSROOM_EXCLUSION: "--exclude-table-data=public.classroom_*" });
        expect(off.filter(arg => /classroom/.test(arg)), file).toEqual([]);
        expect(on.filter(arg => /classroom/.test(arg)), file).toEqual(["--exclude-table-data=public.classroom_*"]);
        expect(on.length, file).toBe(off.length + 1);
        const channel = argsOf({ CLASSROOM_EXCLUSION: "--exclude-table-data=public.classroom_room_*" });
        expect(channel.filter(arg => /classroom/.test(arg)), file).toEqual(["--exclude-table-data=public.classroom_room_*"]);
        expect(channel.length, file).toBe(off.length + 1);
        expect(off).toContain("--exclude-table-data=public.api_rate_limits");
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // 2026-12-05: the weekly backup's second guard. Whatever the policy gave, the dump's own table of contents
  // is read before anything is encrypted: room-channel rows in it stop the run and nothing is kept.
  it("the weekly backup reads the dump's table of contents before encrypting and stops on room-channel rows", async () => {
    const { spawnSync } = await import("node:child_process");
    const { mkdtemp, mkdir, writeFile, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const { workflowStepRun } = await import("./helpers/workflow-step.mjs");
    const text = (await read(".github/workflows/weekly-postgres-backup.yml")).replace(/\r\n/g, "\n");
    const name = "Check the dump holds no room-channel rows";
    const check = workflowStepRun(text, name);
    expect(check).toContain('grep -q "TABLE DATA public classroom_room_" backup-output/restore-list.txt || found=$?');
    // After the dump and its list, before the encryption; the working files go whatever happens.
    expect(text.indexOf("pg_restore --list /backup/production-public.dump > backup-output/restore-list.txt")).toBeLessThan(text.indexOf(`- name: ${name}`));
    expect(text.indexOf(`- name: ${name}`)).toBeLessThan(text.indexOf("- name: Encrypt logical dump"));
    expect(text).toContain("      - name: Remove working files\n        if: always()\n        shell: bash\n        run: rm -rf backup-output\n");
    const dir = await mkdtemp(path.join(tmpdir(), "ihear-channel-list-"));
    try {
      await mkdir(path.join(dir, "backup-output"));
      const list = path.join(dir, "backup-output", "restore-list.txt");
      // As the runner's bash runs a step.
      const run = async (content, before = "") => {
        if (content === null) await rm(list, { force: true }); else await writeFile(list, content);
        return spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", `${before}${check}`], { cwd: dir, encoding: "utf8" });
      };
      // The tables themselves are listed (TABLE); only their rows (TABLE DATA) count. classroom_rooms is no room-channel table.
      const clean = [
        ";",
        "; Archive created at 2026-12-06 18:15:02 UTC",
        "3401; 1259 16500 TABLE public classroom_room_channel postgres",
        "3402; 1259 16510 TABLE public classroom_room_board_lines postgres",
        "3550; 0 16400 TABLE DATA public classroom_lessons postgres",
        "3551; 0 16420 TABLE DATA public classroom_rooms postgres",
      ].join("\n") + "\n";
      expect(await run(clean)).toMatchObject({ status: 0, stdout: "The dump holds no room-channel rows.\n" });
      for (const table of ["classroom_room_channel", "classroom_room_board_lines", "classroom_room_board_parts", "classroom_room_board_ops"]) {
        const refused = await run(`${clean}3600; 0 16600 TABLE DATA public ${table} postgres\n`);
        expect(refused.status, table).toBe(1);
        expect(refused.stdout, table).toBe("The dump holds the room channel's rows (031): nothing is kept\n");
      }
      // grep's own failure (2: the list could not be read) is no "not found": it stops the run too.
      const unread = await run(clean, "grep() { return 2; }\n");
      expect(unread.status).toBe(1);
      expect(unread.stdout).toBe("The dump's table of contents could not be read: nothing is kept\n");
      for (const missing of ["", null]) {
        const refused = await run(missing);
        expect(refused.status, String(missing)).toBe(1);
        expect(refused.stdout, String(missing)).toBe("The dump's table of contents is missing or empty: nothing is kept\n");
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
