# Homepage calendar

Administrators add, edit and delete events in `/admin/calendar`; the homepage shows them
beside the hero photo as soon as a save succeeds. Visitors can only view.

## What is stored

- One published document in `site_settings`, key `home_calendar_v1`, with a record version.
  The same pattern as the Academy content (`docs/academy-content.md`).
- `{ schemaVersion: 2, defaultTimeZone: "America/New_York", events: [...] }`. Each event has an
  id, a title (120 characters), a date, an optional start and end time, the time zone they are
  in, a description (1,000 characters, line breaks kept) and an optional link (`https://` or
  `http://` only, with an optional label of 60 characters). At most 200 events.
- Time zones are described below.
- Event text is entered once and shown in every site language; only the interface labels
  (weekdays, months, buttons) follow the language switch.
- Migration 027 widens the value limit for `home_calendar_v1` to 400,000 characters (enough
  for 200 events at every limit), adds the `calendar` activity type and seeds an empty
  calendar only when the row is absent. It never changes a saved calendar. The seed is the
  calendar's first form (version 1), which the store reads as an empty version-2 calendar.
- A hosted deployment without its row answers 503; it never shows an empty calendar in place
  of a missing one. Local development without a database uses `data/home-calendar.json`.

## Time zones

Since 2026-12 (Justine: Eastern Time first, the visitor chooses):

- An event keeps the date and wall-clock times as entered and the IANA time zone they are in
  (`timeZone`, US Eastern for a new event). The zone's own rules give the instant, so daylight
  saving time is followed. A time the zone skips or has twice on that date is refused
  (`nonexistent_time`, `ambiguous_time`), as for a lesson (`lib/zoned-time.ts`). An all-day
  event has no instant: it stays on its date in every time zone.
- Visitors see US Eastern time first (`defaultTimeZone`). A list on the homepage calendar and on
  /events offers US Eastern, Central, Mountain and Pacific time, Taipei time, Beijing time and
  "my time zone" (the device's own). The choice is kept in this browser (localStorage
  `ihear-calendar-zone`, optional) and is shared by the homepage and /events. Days on the month
  grid, "today" and "past" are those of the chosen zone. A visitor whose device is in a
  different zone from the one shown also sees the device's time on a second line.
- The interface language is unchanged: it follows the site's language switch.
- `GET` also returns `instants`: for each timed event its start and end as UTC instants, worked
  out on the server. The pages only format those instants; they do no time-zone arithmetic.
- **Calendars saved earlier (version 1).** Every time was Taipei time. The store reads such a
  row as version 2 with `timeZone: "Asia/Taipei"` on every event, so the same moments are
  shown; no migration is needed. The stored row itself changes to version 2 only when an
  administrator next saves. A request must already be version 2: a calendar page left open
  across the release is told to reload.
- **Rolling back** to a release before this one after an administrator has saved needs the
  stored row put back in version 1 (from the backup, or by removing each event's `timeZone`,
  converting its times to Taipei time and restoring `schemaVersion: 1, timeZone:
  "Asia/Taipei"`): the earlier code answers 503 for a version-2 row.

## Requests

- `GET /api/home-calendar`: `{ config, recordVersion, instants }`, `no-store`. Never the
  editor's identity.
- `POST /api/home-calendar`: `{ config, expectedVersion }`. Requires a same-origin request
  and an owner or an enabled editor, resolved again on every save (a disabled editor loses
  access at once). A stale `expectedVersion` answers 409 and changes nothing; a missing one
  428. Each save writes one `admin_activity_log` entry (`calendar.events.updated`, with the
  created, updated and deleted event ids).
- The homepage script (`assets/home-calendar.js`) builds every element with `textContent`
  and accepts only `http(s)` links, opened with `rel="noopener noreferrer"`. An administrator
  also sees a link to `/admin/calendar`.

## Layout

- 1280 px and wider: three columns (text .85fr, photo 1fr, calendar 270 px; the photo is
  425 px wide). The two stat cards on the photo get smaller there, and the English heading is
  capped at 3rem so "Communication" fits its column.
- 1001–1279 px: the calendar moves below the text and photo, with the list beside the month
  (also from 721 px when the hero is one column).
- 720 px and narrower: one column (text, photo, calendar).
- The homepage lists at most two events without their descriptions, and links to the full page.

## The full calendar page (/events)

- A managed public page (`events.html`, the shared header and footer) whose body
  `assets/home-calendar.js` renders from the same `GET /api/home-calendar`: no other data.
- Three layouts of the same events, switched by tabs (arrow keys move between them):
  **Monthly** (titles inside the days; dots and the day's list on a phone), **Agenda**
  (upcoming events by month with a date badge) and **Pinboard** (event cards; one column on a
  phone). Past events sit behind "show past events" in Agenda and Pinboard.
- The choice is kept in `?view=` and in this browser (localStorage, optional); without one a
  phone starts on Agenda and a computer on Monthly. Every layout shows the empty state.
- The time zone list sits beside the layout tabs (above them on a phone).
- `/events.html` redirects to `/events` like the other pages; the page is in the sitemap.

## Tests

- `npm run test:calendar`: model, time zones, API and local store (48).
- `npm run test:calendar:postgres`: migration 027 and store transactions in a disposable
  localhost-only Docker `postgres:17-alpine` (6).
- `npm run test:calendar:browser`: the built application with test-only sessions.
  `home-calendar.smoke.mjs` (13): layouts at 1440, 1100 and 390 px, add (in US Eastern time,
  with the Taiwan conversion shown), validate, edit, conflict, delete, Eastern time first with
  the device's time below it, choosing and remembering a time zone, language switch,
  administrator link, refused writes.
  `home-calendar-views.smoke.mjs` (11): the /events page's three layouts empty and with events
  on a computer and a phone, the time zone list, the remembered choices, and the homepage at
  eight sizes (1920–390 px) checked for overlap, sideways scrolling, the stats band and English
  text in its column.

## Before a production release

1. Take and verify a backup (the restorable-backup tool) and rehearse 027 on the restored
   copy. 027 changes the migration ledger, so the backup tool's post-025/026 checks must
   accept a ledger that also records 027.
2. Apply 027 through the existing runner, then deploy; check the homepage at the three widths
   and that visitors see no admin link.
3. The P3 classroom prototype drafted its own 027; whichever ships second is renumbered.
