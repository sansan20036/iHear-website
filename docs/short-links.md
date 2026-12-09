# Short links and pages of links

Administrators manage `ihearus.org/<name>` and `ihearus.org/<name>/<link>` in `/admin/links`
(2026-12-10). Paths only: no subdomain is created.

- A first-level name either **forwards directly** to one `https://` address, or shows a
  **page of links** (its heading, an optional introduction and its links).
- Each second-level link forwards to its own address. A page of links lists only the links that
  are switched on **and** marked "show on the page"; a link that is not shown still forwards.
- `/reflection` (the tutors' lesson-reflection form, 2026-12-09) is the first short link. It was
  a redirect in `next.config.mjs`; it is built in (`REFLECTION_FORM_URL` in
  `lib/short-links-types.ts`) and seeded by the draft migration, so it keeps working before the
  migration, after it, and while the database cannot be reached.
- All administrators (owners and enabled editors) may manage the links, like the homepage
  calendar; every save is in the audit log, with the host each new or changed address points to.
- Names are matched without regard to case (`/Reflection` forwards like `/reflection`; before
  the move only the lowercase name did).

## What is stored

- One published document in `site_settings`, key `short_links_v1`, with a record version: the
  same pattern as the homepage calendar (`docs/home-calendar.md`).
- `{ schemaVersion: 1, entries: [...] }`. An entry has an id, a name (lowercase letters, digits
  and inner hyphens, at most 40), a mode (`redirect` or `collection`), an address (redirect
  only), a heading (120; required for a page), an introduction (1,000, line breaks kept), on/off
  and its links. A link has an id, a name, a heading, a type (form, assignment, video, document,
  other), an address, a note (200), on/off and shown/not shown. At most 100 entries, 50 links per
  entry, 300 links in all, 300,000 characters in all.
- Text is entered once and shown in every language; the page around it (types, "no links yet",
  the language switch) follows the visitor's language: `?lang=`, else the site's `ihear-lang`
  cookie, else the browser.
- Local development without a database uses `data/short-links.json`, starting with `/reflection`.

## What is refused when saving

- Names: anything but lowercase letters, digits and inner hyphens (so no dots, slashes,
  underscores or encoded characters), duplicates, and every name in `SHORT_LINKS_RESERVED_SLUGS`:
  each top-level folder of `app/`, each public page, each file the build puts in `public/`, the
  names `next.config.mjs`, `proxy.ts` and `vercel.json` use, and a few kept for the site.
  `tests/short-links-routes.test.mjs` fails when a new route is missing from the list. A stored
  name that becomes reserved later is never answered (the site's route wins) and must be renamed
  before the next save; it does not take the other links down.
- Addresses: only `https://`; no user name or password; no IP address, `localhost`, one-label
  name or private top-level name (`.local`, `.internal`, …); no spaces or control characters;
  at most 1,000 characters. Saved in the URL parser's form (a Unicode domain becomes `xn--…`).
- Headings and notes: no control characters, and none of the invisible marks that can make text
  read differently from what it is (direction overrides and isolates, zero-width space,
  byte-order mark); emoji joiners are allowed.
- Loops: an address on the site's own hosts (`ihearus.org`, `www.ihearus.org`, the host the
  save came to, and Vercel's names for the deployment: `VERCEL_URL`, `VERCEL_BRANCH_URL`,
  `VERCEL_PROJECT_PRODUCTION_URL`) is followed through the short links (case, trailing slash, `%` encoding, query
  and doubled slashes ignored); a chain that comes back is refused, and so is a chain of more
  than 5 short links. Addresses on other sites are not fetched: a loop through another site's
  own redirect, or through another name of this site that the deployment does not know, cannot be
  seen here (the browser stops it after a few hops).
- A later, stricter rule must come with a check of the stored document: the stored document is
  checked again on every read, and one that no longer passes makes every link but the built-in
  `/reflection` answer `503` until it is fixed in the database.

## What visitors get

- `app/[publicPage]/route.ts`: the public pages first, then the short links;
  `app/[publicPage]/[sub]/page.ts`: the second level, a page so that a miss shows the site's own
  "page not found" exactly as any unknown two-level address did before. Static routes always win.
- A forward is `307` with `Cache-Control: private, no-store` (temporary, as `/reflection` was),
  to the saved address; the visitor's own query is appended after the address's own, as the old
  `next.config.mjs` redirect did.
- A page of links is server-rendered HTML with every value escaped, `noindex`, no script, and
  links with `rel="noopener noreferrer"`; the site's headers (CSP, frame ancestors) apply.
- A name that cannot be a short link (reserved, wrong form, three levels) is `404` without any
  database read (at the second level: the site's own 404 page). The name is decoded once: `%2F` is never a
  slash and `%25…` is never decoded twice.
- Each instance reads the document at most once every 10 seconds. A read that has not answered in
  2 seconds counts as failed, and after a failure the instance does not ask the database again
  for 5 seconds, so visitors and scanners never add one query per request to a database in
  trouble. Meanwhile the last good copy answers for up to 10 minutes; after that `/reflection`
  still forwards to the built-in address and any other first-level name answers `503` (a
  second-level name `500`), never a misleading `404`. (So during a long outage, an instance with
  no copy sends `/reflection` to the built-in address even if an administrator has changed it.)
- Only `GET` and `HEAD` are answered (`405` otherwise); the old `next.config.mjs` redirect
  answered every method.

## Requests

- `GET /api/short-links`: administrators only; `{ config, recordVersion }`, `no-store`, never
  the editor's identity. `503 SHORT_LINKS_NOT_INSTALLED` before the migration.
- `POST /api/short-links`: `{ config, expectedVersion }`; same origin, an owner or an enabled
  editor resolved again on every save, the admin rate limit. 409 on a stale version, 428 without
  one, 400 with `field` and `reason` for a refused value. One `admin_activity_log` entry per save
  (`short_links.updated`, entity type `short_link`, the names created, updated, renamed and
  deleted, and `<name>.target <host>` or `<old host> -> <new host>` for addresses: the host only,
  never a path or query).

## Database (draft 033)

- `db/short-links/033_short_links.sql`, outside `db/migrations` on purpose (like 031 and 032):
  widens `site_settings_value_length` for `short_links_v1` (300,000), adds `short_link` to
  `admin_activity_log_entity_type_check`, and seeds `/reflection` when the row is absent. One `DO` block, so it applies whole or not at
  all however it is run. Safe to run twice; never overwrites saved links.
- `033_short_links.check.sql`: read-only facts before and after (run inside
  `BEGIN READ ONLY … ROLLBACK`).
- `033_short_links.down.sql`: removes the row (only with
  `SET ihear.short_links_down_confirmed = 'yes'` once links were saved), restores both checks,
  and keeps audit history (the audit check keeps `short_link` while entries name it).
- `scripts/audit-database.mjs` knows the new limit.

## Tests

- `npm run test:short-links`: model, loops, resolution, visitors' answers, API and local store,
  and the reserved routes.
- `npm run test:short-links:postgres`: draft 033 on migrations ≤030 + 031 + 032, the store's
  transactions, limits and the down file (Docker `SHORT_LINKS_PG=1`, or `SHORT_LINKS_PG_URL` for
  an empty local database; the test and the store take turns on one connection).
- `npm run test:short-links:browser`: the built application with test-only sessions: the
  owner's whole flow in `/admin/links`, forwards, pages of links in three languages, the site's
  own routes unchanged, refused reads and writes, conflict, phone width.
