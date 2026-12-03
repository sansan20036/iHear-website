// Recording watch (2026-12-04): its switch and its mail settings, all read from the site's settings
// (Vercel), never written in the code: the repository is public.
//
// CLASSROOM_RECORDING_WATCH=on   the scheduled tick also runs the watch (automatic retries, the daily
//                                look at each recording's copy in Drive, e-mails). Anything else: off.
// CLASSROOM_NOTICE_TO            who gets the e-mails: addresses separated by commas (at most 5). The
//                                user, 2026-12-04: the user and iHear's inbox.
// ACADEMY_INQUIRY_FROM, RESEND_API_KEY
//                                the sender and the mail service the inquiry form already uses.

export const recordingWatchOn = (env = process.env) => env.CLASSROOM_RECORDING_WATCH === 'on';

export const MAX_RECIPIENTS = 5;
const ADDRESS = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,180}\.[A-Za-z]{2,24}$/;

// The recipients, or none at all when any entry is not an address (a typo must not quietly drop
// someone): the notices then wait, and the watch's answer says why.
export function noticeRecipients(env = process.env) {
  const entries = String(env.CLASSROOM_NOTICE_TO ?? '').split(',').map(entry => entry.trim()).filter(Boolean);
  if (!entries.length || entries.length > MAX_RECIPIENTS || entries.some(entry => !ADDRESS.test(entry))) return [];
  return [...new Set(entries.map(entry => entry.toLowerCase()))];
}

// "address" or "Display Name <address>", as the inquiry form takes it.
export function noticeSender(env = process.env) {
  const text = String(env.ACADEMY_INQUIRY_FROM ?? '').trim();
  const named = /^[A-Za-z0-9 .'&()-]{1,64} <([^<>\s]+)>$/.exec(text);
  return ADDRESS.test(named ? named[1] : text) ? text : '';
}

// Everything sending needs, or the reason it cannot send yet (never the values themselves).
export function mailSettings(env = process.env) {
  const apiKey = String(env.RESEND_API_KEY ?? '').trim();
  const from = noticeSender(env);
  const to = noticeRecipients(env);
  const missing = [!apiKey && 'RESEND_API_KEY', !from && 'ACADEMY_INQUIRY_FROM', !to.length && 'CLASSROOM_NOTICE_TO'].filter(Boolean);
  return missing.length ? { ok: false, missing } : { ok: true, apiKey, from, to };
}
