// 2026-11-29: for the site's own code. An error the code caught and showed a message for, and a
// step worth knowing on the way to one (a code, a count: never a name, never a chat line, never an
// address with a key). Both do nothing where error reporting is off, where its chunk is not loaded
// yet, and on the server; neither ever throws. This file names no Sentry thing and loads none:
// what it calls is put on the window by lib/error-report/client.ts, when that is loaded.

type Note = Record<string, string | number | boolean>;
type Hooks = {
  __ihearReport?: (error: unknown, where?: string) => void;
  __ihearNote?: (message: string, data?: Note) => void;
};
const hooks = (): Hooks | null => (typeof window === "undefined" ? null : (window as unknown as Hooks));

export function reportError(error: unknown, where?: string) {
  try {
    hooks()?.__ihearReport?.(error, where);
  } catch {
    // A report must never break the page.
  }
}

export function noteStep(message: string, data?: Note) {
  try {
    hooks()?.__ihearNote?.(message, data);
  } catch {
    // As above.
  }
}
