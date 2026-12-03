-- Recording watch (2026-12-04) DRAFT: stops the database's calls to the scheduled tick and removes the
-- stored secret. The extensions stay (other uses may come; removing them is a separate decision).
-- After this the site files recordings only while an owner's page is open or Zoom notifies it, as
-- before. Applied by hand through the reviewed route for production SQL.
SELECT cron.unschedule('ihear-classroom-tick')
WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ihear-classroom-tick');

DELETE FROM vault.secrets WHERE name = 'ihear_classroom_cron_secret';
