// Recording watch (2026-12-04): sends one notice through the mail service the inquiry form already
// uses (Resend), under the notice's own key as the Idempotency-Key. Resend keeps a key for 24 hours:
// the same key with the same e-mail answers as the first time without sending again, so a send whose
// answer was lost (a timeout, a stopped function) is simply sent again under its key. The outbox gives
// up well within those 24 hours (see RETRY_AFTER_MS), so a retry never falls outside them.
//
// The answer is one of: sent (with the service's id), retry (after a while), dead (a settings
// problem retrying cannot fix). Only codes are kept, never the e-mail or the service's whole answer.
export const RESEND_EMAILS_URL = 'https://api.resend.com/emails';
export const idempotencyKeyOf = key => `ihear-classroom/${key}`;

// Waits before the 1st, 2nd... retry; after the last one the notice is dead. 7 retries over about
// 8 hours: far inside the 24 hours the mail service remembers a key.
export const RETRY_AFTER_MS = Object.freeze([60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000, 60 * 60_000, 2 * 60 * 60_000, 4 * 60 * 60_000]);

async function errorName(response) {
  try {
    const text = await response.text();
    const body = text.length <= 4096 ? JSON.parse(text) : null;
    return body && typeof body.name === 'string' ? body.name.slice(0, 60) : '';
  } catch {
    return '';
  }
}

const retryAfterOf = value => {
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 60 * 60_000);
  const at = Date.parse(String(value ?? ''));
  return Number.isFinite(at) ? Math.max(0, Math.min(at - Date.now(), 60 * 60_000)) : 0;
};

export async function sendNotice({ notice, mail, fetchImpl = globalThis.fetch, timeoutMs = 8_000 }) {
  const body = JSON.stringify({ from: mail.from, to: mail.to, subject: notice.subject, text: notice.body });
  let response;
  try {
    response = await fetchImpl(RESEND_EMAILS_URL, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        Authorization: `Bearer ${mail.apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKeyOf(notice.key),
      },
      body,
    });
  } catch (error) {
    // It may have been accepted before the answer was lost: sent again under the same key.
    return { outcome: 'retry', error: error?.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK' };
  }
  if (response.ok) {
    const id = await response.json().then(answer => (typeof answer?.id === 'string' ? answer.id.slice(0, 100) : null), () => null);
    return { outcome: 'sent', messageId: id };
  }
  const name = await errorName(response);
  const code = `HTTP_${response.status}${name ? `_${name}` : ''}`.slice(0, 120);
  // The same key is still being sent by another request: look again shortly.
  if (response.status === 409 && name === 'concurrent_idempotent_requests') return { outcome: 'retry', error: code, retryAfterMs: 30_000 };
  // The key was already used with other content (the recipients were changed in between): an
  // e-mail went out under it once, and a new key could send it twice. Counted as sent.
  if (response.status === 409 && name === 'invalid_idempotent_request') return { outcome: 'sent', messageId: null, error: code };
  if (response.status === 429) return { outcome: 'retry', error: code, retryAfterMs: retryAfterOf(response.headers.get('retry-after')) };
  if (response.status >= 500) return { outcome: 'retry', error: code };
  // 400, 401, 403, 422...: the key, the sender or an address is not accepted. Retrying cannot help.
  return { outcome: 'dead', error: code };
}
