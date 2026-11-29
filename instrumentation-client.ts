// Next.js runs this file in the browser on every page, before the page comes alive.
//
// 2026-11-29 (the user: try Sentry for errors): error reports from classroom pages, and only from
// them. Without NEXT_PUBLIC_SENTRY_DSN in the build this does nothing at all. With it, a classroom
// address loads lib/error-report/client.ts in its own chunk; every other page pays for the few
// lines below and nothing else. Errors met before that chunk arrives are kept (three at most) and
// handed to it.

const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
const isClassroom = (path: string) => path === "/classroom" || path.startsWith("/classroom/");

let asked = false;
function start() {
  if (asked || !dsn) return;
  asked = true;
  const early: unknown[] = [];
  const onError = (event: ErrorEvent) => { if (early.length < 3) early.push(event.error ?? new Error(event.message)); };
  const onRejection = (event: PromiseRejectionEvent) => { if (early.length < 3) early.push(event.reason); };
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  const done = () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
  import("./lib/error-report/client")
    .then((loaded) => { done(); loaded.startErrorReport(dsn, early); })
    .catch(done);
}

if (dsn && typeof window !== "undefined" && isClassroom(window.location.pathname)) start();

// A move inside the site (no page load) into a classroom starts it too.
export function onRouterTransitionStart(url: string) {
  try {
    if (dsn && isClassroom(new URL(url, window.location.href).pathname)) start();
  } catch {
    // An address that cannot be read is no reason to stop the move.
  }
}
