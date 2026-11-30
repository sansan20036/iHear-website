import { addBreadcrumb, captureException, dedupeIntegration, eventFiltersIntegration, globalHandlersIntegration, init, linkedErrorsIntegration, withScope } from "@sentry/browser";
import type { ErrorEvent } from "@sentry/browser";

// @ts-ignore - plain JavaScript tested with node --test.
import { ERROR_REPORT_PATH, PAGE_REPORT_LIMIT } from "./envelope.mjs";
// @ts-ignore - plain JavaScript tested with node --test.
import { scrubBreadcrumb, scrubEvent } from "./scrub.mjs";

// 2026-11-29 (the user: try Sentry for errors): error reports from a classroom page. This file is
// loaded only where instrumentation-client.ts asks for it (a classroom address, and a DSN in the
// build), in its own chunk: no other page carries Sentry.
//
// Errors only. What Sentry would add by itself is switched off, and only four parts are put back:
// errors nobody caught and promises nobody answered, an error's cause, no report twice in a row,
// and Sentry's own list of noise that is nobody's error. Nothing wraps fetch, timers, clicks or
// the console: a report must never change how the lesson runs, and those can carry a name or a
// chat line. Every report is rebuilt from the list of what may leave (scrub.mjs) and goes to this
// site's own relay (app/api/error-report), which rebuilds it once more.
//
// An error thrown while React draws the page arrives too, as long as the app has no error boundary
// of its own (it has none): Next.js then hands the error to the browser's own reportError(), which
// is an uncaught error like any other (next/dist/client/react-client-callbacks, read on 16.4.1,
// 2026-11-29). An app/**/error.tsx added later catches such errors itself and must hand them over
// with reportError() of lib/error-report/report.ts.

type Note = Record<string, string | number | boolean>;
declare global {
  interface Window {
    // For the site's own code: an error it caught and showed a message for, and a step worth
    // knowing on the way to one. Both do nothing where error reporting is off.
    __ihearReport?: (error: unknown, where?: string) => void;
    __ihearNote?: (message: string, data?: Note) => void;
  }
}

let started = false;

export function startErrorReport(dsn: string, early: unknown[] = []) {
  if (started || typeof window === "undefined") return;
  started = true;
  let sent = 0;
  init({
    dsn,
    tunnel: ERROR_REPORT_PATH,
    defaultIntegrations: false,
    integrations: [globalHandlersIntegration(), linkedErrorsIntegration({ limit: 3 }), dedupeIntegration(), eventFiltersIntegration()],
    dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false },
    // The default rewrites a failed fetch's own message, which code that reads it would trip on.
    enhanceFetchErrorMessages: false,
    sendClientReports: false,
    maxBreadcrumbs: 30,
    normalizeDepth: 3,
    ignoreErrors: [/^ResizeObserver loop/],
    // A report goes to this site's own relay as the page's other requests do, with the site's own
    // cookies. "omit" was tried first and kept every report from a protected test site out: Vercel
    // lets a request through to it only with its own cookie (seen on the test site, 2026-12-01).
    // Nothing more leaves for it: the relay reads no cookie and hands none on.
    transportOptions: { fetchOptions: { credentials: "same-origin" } },
    beforeBreadcrumb: (crumb) => scrubBreadcrumb(crumb),
    beforeSend: (event) => {
      if (sent >= PAGE_REPORT_LIMIT) return null;
      sent += 1;
      // The rebuilt report is an error event still: the list of what may leave has no other kind.
      return scrubEvent({ ...event, request: { url: window.location.href, headers: { "User-Agent": navigator.userAgent } } }) as unknown as ErrorEvent | null;
    },
  });
  window.__ihearReport = (error, where) => {
    withScope((scope) => {
      if (where) scope.setTag("where", String(where).slice(0, 40));
      captureException(error);
    });
  };
  window.__ihearNote = (message, data) => {
    addBreadcrumb({ category: "ihear", level: "info", message, data });
  };
  for (const error of early.slice(0, 3)) captureException(error);
}
