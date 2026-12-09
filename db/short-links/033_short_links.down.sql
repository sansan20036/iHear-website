-- Short links (2026-12-10) DRAFT rollback of db/short-links/033_short_links.sql. Not applied by any
-- project tool; only tests/short-links-postgres.test.mjs runs it, on a disposable local PostgreSQL.
--
-- Normally NOT needed: the change only widens two checks and adds one row, and a site without the
-- short links code (fab477e and before) never reads that row. Rolling back the site alone brings
-- /reflection back through next.config.mjs. Run this only to remove the short links for good, after
-- saving the row (033_short_links.check.sql prints it).
--
-- It removes the short_links_v1 row and puts both checks back as 027/028 left them. A document an
-- administrator has saved (record version above 1) is removed only when this session says so first:
--   SET ihear.short_links_down_confirmed = 'yes';
-- Audit entries that name short_link are history and are never deleted: while any exists, the audit
-- check keeps allowing 'short_link' (and says so); everything else is restored.

DO $short_links_down$
DECLARE
  saved_version INTEGER;
  audit_rows BIGINT;
BEGIN
  -- As in 033: wait at most 5 seconds for the tables' locks, never queue page reads behind this.
  PERFORM set_config('lock_timeout', '5s', true);
  SELECT record_version INTO saved_version FROM public.site_settings WHERE key = 'short_links_v1';
  IF saved_version > 1 AND coalesce(current_setting('ihear.short_links_down_confirmed', true), '') <> 'yes' THEN
    RAISE EXCEPTION 'short_links_v1 holds links saved by an administrator (version %): save the row first, then SET ihear.short_links_down_confirmed = ''yes''', saved_version;
  END IF;
  IF saved_version IS NOT NULL THEN
    DELETE FROM public.site_settings WHERE key = 'short_links_v1';
  END IF;

  ALTER TABLE public.site_settings DROP CONSTRAINT IF EXISTS site_settings_value_length;
  ALTER TABLE public.site_settings ADD CONSTRAINT site_settings_value_length CHECK (
    char_length(value) BETWEEN 1 AND CASE
      WHEN key = 'academy_content_v2' THEN 60000
      WHEN key = 'academy_pricing_v1' THEN 8000
      WHEN key = 'home_calendar_v1' THEN 400000
      ELSE 500
    END
  );

  SELECT count(*) INTO audit_rows FROM public.admin_activity_log WHERE entity_type = 'short_link';
  IF audit_rows > 0 THEN
    RAISE NOTICE 'kept short_link in admin_activity_log_entity_type_check: % audit entries name it', audit_rows;
  ELSE
    ALTER TABLE public.admin_activity_log DROP CONSTRAINT IF EXISTS admin_activity_log_entity_type_check;
    ALTER TABLE public.admin_activity_log ADD CONSTRAINT admin_activity_log_entity_type_check
      CHECK (entity_type IN ('team', 'impact', 'admin', 'resource', 'academy', 'calendar', 'classroom'));
  END IF;
END;
$short_links_down$;
