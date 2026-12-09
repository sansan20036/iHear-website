-- Short links (2026-12-10): READ-ONLY facts before and after db/short-links/033_short_links.sql.
-- Run inside BEGIN READ ONLY; … ROLLBACK; (it reads only; any write would fail there). It prints no
-- secret: constraint definitions, row counts, lengths and the short links' names and addresses
-- (the same addresses visitors are sent to).

-- The server and the migrations it has recorded (production stood at 030 on 2026-11-23).
SELECT current_setting('server_version') AS server_version,
       (SELECT max(version) FROM public.schema_migrations) AS last_recorded_migration;

-- The two checks this file replaces, as they are now.
SELECT con.conname, pg_get_constraintdef(con.oid) AS definition
FROM pg_constraint con
JOIN pg_class rel ON rel.oid = con.conrelid
WHERE rel.relnamespace = 'public'::regnamespace
  AND con.conname IN ('site_settings_value_length', 'admin_activity_log_entity_type_check')
ORDER BY con.conname;

-- Rows the new value check would refuse: must be none before applying.
SELECT key, char_length(value) AS characters
FROM public.site_settings
WHERE char_length(value) NOT BETWEEN 1 AND CASE
    WHEN key = 'academy_content_v2' THEN 60000
    WHEN key = 'academy_pricing_v1' THEN 8000
    WHEN key = 'home_calendar_v1' THEN 400000
    WHEN key = 'short_links_v1' THEN 300000
    ELSE 500
  END;

-- Audit entries the new audit check would refuse: must be none before applying.
SELECT entity_type, count(*) AS entries
FROM public.admin_activity_log
WHERE entity_type NOT IN ('team', 'impact', 'admin', 'resource', 'academy', 'calendar', 'classroom', 'short_link')
GROUP BY entity_type;

-- The short links document: absent before, version 1 with /reflection after.
SELECT key, record_version, updated_by, updated_at, char_length(value) AS characters
FROM public.site_settings WHERE key = 'short_links_v1';
SELECT entry ->> 'slug' AS name, entry ->> 'mode' AS mode, entry ->> 'enabled' AS enabled,
       entry ->> 'target' AS target, jsonb_array_length(entry -> 'links') AS links
FROM public.site_settings, jsonb_array_elements(value::jsonb -> 'entries') AS entry
WHERE key = 'short_links_v1'
ORDER BY 1;

-- What a rollback would keep (audit history is never deleted).
SELECT count(*) AS short_link_audit_entries FROM public.admin_activity_log WHERE entity_type = 'short_link';
