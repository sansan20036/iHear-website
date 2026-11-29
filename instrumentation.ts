import type { Instrumentation } from "next";

// @ts-ignore - plain JavaScript tested with node --test.
import { reportServerError } from "./lib/error-report/server.mjs";

// Next.js loads this file once in each running copy of the server.
//
// 2026-11-29 (the user: try Sentry for errors): an error the server met while answering a request
// and nobody caught is sent to Sentry by lib/error-report/server.mjs. Off without
// NEXT_PUBLIC_SENTRY_DSN; it never throws, waits 1.5 seconds at most and sends five a minute at
// most from one copy of the server.
export function register() {}

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  await reportServerError({ error, request, context });
};
