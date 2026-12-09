-- Short links (2026-12-10) DRAFT: ihearus.org/<name> and ihearus.org/<name>/<link>, managed in
-- /admin/links (lib/short-links-types.ts). One published document in site_settings, key
-- short_links_v1, saved like the homepage calendar (027): a record version, an optimistic version
-- check on every save, and an admin_activity_log entry (entity type short_link) in the same
-- transaction. No new table, no new column, no change to any other row.
--
-- NOT a migration yet. Like db/room-channel (031) and db/recording-watch (032) it lives outside
-- db/migrations on purpose: the project's runner (scripts/migrate-database.mjs) applies EVERY file
-- it finds in db/migrations that a database has not recorded, so a file placed there would ride into
-- the next run against any database, production included. Only tests/short-links-postgres.test.mjs
-- applies this file, to a disposable local PostgreSQL. Production gets it only through the reviewed
-- route for production SQL (read-only precheck, this file, read-only postcheck), on the user's word.
--
-- The site works before and after this file: without the row, visitors get the built-in /reflection
-- (lib/short-links-types.ts builtinShortLinks) and /admin/links says the database is not set up.
-- Safe to run twice: the two constraints are replaced by the same definitions and the row is only
-- added when absent (a saved document is never overwritten and its version never incremented).

-- 1. Room for the document: the same limits as 027 for every other key, plus short_links_v1.
--    (lib/short-links-types.ts SHORT_LINKS_MAX_DOCUMENT_CHARACTERS = 300,000.)
ALTER TABLE public.site_settings DROP CONSTRAINT IF EXISTS site_settings_value_length;
ALTER TABLE public.site_settings ADD CONSTRAINT site_settings_value_length CHECK (
  char_length(value) BETWEEN 1 AND CASE
    WHEN key = 'academy_content_v2' THEN 60000
    WHEN key = 'academy_pricing_v1' THEN 8000
    WHEN key = 'home_calendar_v1' THEN 400000
    WHEN key = 'short_links_v1' THEN 300000
    ELSE 500
  END
);

-- 2. The audit log may name the short links: 028's list plus 'short_link'.
ALTER TABLE public.admin_activity_log DROP CONSTRAINT IF EXISTS admin_activity_log_entity_type_check;
ALTER TABLE public.admin_activity_log ADD CONSTRAINT admin_activity_log_entity_type_check
  CHECK (entity_type IN ('team', 'impact', 'admin', 'resource', 'academy', 'calendar', 'classroom', 'short_link'));

-- 3. The first document: /reflection, exactly the redirect next.config.mjs had (2026-12-09), so
--    nobody using it notices the move. The guard also keeps the settings statement trigger from
--    firing on a rerun.
DO $short_links_seed$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.site_settings WHERE key = 'short_links_v1') THEN
    INSERT INTO public.site_settings (key, value, record_version, updated_by)
    VALUES (
      'short_links_v1',
      '{"schemaVersion":1,"entries":[{"id":"builtin-reflection","slug":"reflection","mode":"redirect","target":"https://script.google.com/macros/s/AKfycbzB2jrVcUq8sMGL2YQtCZn5iO780tAPCsOZM-g4R9t4_mdPXzXV4MQSBad5zeoYR3nh/exec","title":"Reflection","description":"","enabled":true,"links":[]}]}',
      1,
      'migration-033'
    )
    ON CONFLICT (key) DO NOTHING;
  END IF;
END;
$short_links_seed$;
