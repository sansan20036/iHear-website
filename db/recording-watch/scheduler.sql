-- Recording watch (2026-12-04) DRAFT: the database calls the site's scheduled tick every 5 minutes
-- (Supabase pg_cron + pg_net; the user chose this over GitHub's schedule, which runs hours late, and
-- Vercel's, once a day). The tick files recordings, checks them and sends the watch's e-mails with
-- nobody's page open. Each call is safe to overlap with the next one, with the owners' pages and with
-- Zoom's notifications: every job, operation and notice is claimed under a lease (see
-- 032_classroom_recording_watch.sql and tools/recording-pathway/classroom/recording-filing.mjs).
--
-- NOT run by any runner or test. Applied by hand through the reviewed route for production SQL, on
-- the user's word, after 032 is in place and CRON_SECRET is set on the site (same value). The extension
-- statements follow Supabase's documentation for pg_cron and pg_net; check them against it again on
-- the day this is applied.
--
-- The secret is given on the command line and stored only in Supabase Vault (encrypted); it is never
-- written into this file, the repository, a log or a report:
--   psql "<database url>" -v ON_ERROR_STOP=1 -v cron_secret="<CRON_SECRET>" \
--        -v tick_url='https://www.ihearus.org/api/classroom/scheduled-tick' -f scheduler.sql
-- Running it again changes nothing but the schedule's command (cron.schedule with the same name
-- replaces the job); the secret is created only if it is not there yet.

CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

SELECT vault.create_secret(:'cron_secret', 'ihear_classroom_cron_secret', 'Bearer secret for the iHear classroom scheduled tick')
WHERE NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'ihear_classroom_cron_secret');

-- Every 5 minutes. The site gives the call up to 60 seconds; pg_net waits as long, so the answer is
-- kept in net._http_response (for a few hours) for a read-only look afterwards.
SELECT cron.schedule(
  'ihear-classroom-tick',
  '*/5 * * * *',
  format(
    $job$SELECT net.http_get(url := %L, headers := jsonb_build_object('Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'ihear_classroom_cron_secret')), timeout_milliseconds := 60000);$job$,
    :'tick_url'
  )
);
