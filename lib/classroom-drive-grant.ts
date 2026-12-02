import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";

// @ts-ignore - shared classroom logic, plain JavaScript tested with node --test.
import { createGoogleDrive } from "../tools/recording-pathway/classroom/google-drive.mjs";
// @ts-ignore - shared classroom logic, plain JavaScript tested with node --test.
import { allowedDriveDomains, drivePermissionProblems, FAILURE, FilingError } from "../tools/recording-pathway/classroom/recording-filing.mjs";
// @ts-ignore - the grant's token handling (drive.file only), tested with node --test.
import { DRIVE_FILE_SCOPE, GOOGLE, revokeToken, scopeWithin, tokenProvider } from "../tools/recording-pathway/drive-test/oauth.mjs";
import type { ClassroomEvent, ClassroomStore } from "./classroom-store";

// 2026-11-29 (the user chose 「老師本人授權」 for the production recordings): the site's own Drive
// grant. An owner presses 「連接 Google Drive」 on the fixed rooms page, Google asks the account she
// picks for drive.file alone (see only the files this site makes), and the site keeps the refresh
// token, sealed with a key from AUTH_SECRET, as one server fact (classroom_events, under the
// DRIVE-GRANT pseudo lesson, replaced by each new connection: no migration). The recordings go
// into a folder the site makes in that account's My Drive, so nobody else can open them unless the
// owner shares the folder (the filing's sharing check still runs before every upload).
// 2026-12-01 (the user: 重新連接沿用原資料夾): connecting again with the same Google account keeps
// that folder, also after its owner moved it into another folder of hers (previousFolder below).
//
// No Google Cloud change is needed: the grant uses the site's sign-in client (AUTH_GOOGLE_ID and
// AUTH_GOOGLE_SECRET) and its registered return address, /api/auth/callback/google. The sign-in
// route hands that address to this module only when the browser carries the sealed connect cookie
// this module made for an owner and Google's state matches it; every other return is Auth.js's.
// Only with CLASSROOM_DRIVE_GRANT=site.

type Env = Record<string, string | undefined>;
// The shared JavaScript's defaults make TypeScript read these narrower than they are.
const revokeGrant = revokeToken as (input: { token: string; endpoint?: string; fetchImpl?: typeof fetch }) => Promise<number>;
const domainsAllowed = allowedDriveDomains as (env?: Env) => string[];

export const DRIVE_GRANT_LESSON = "DRIVE-GRANT";
export const DRIVE_GRANT_KEY = "server.drive_grant";
const GRANT_TYPE = "server.drive_grant";
export const DRIVE_CONNECT_COOKIE = "ihear-drive-connect";
export const DRIVE_CALLBACK_PATH = "/api/auth/callback/google";
export const DRIVE_RETURN_PATH = "/admin/classrooms/rooms";
export const DRIVE_FOLDER_NAME = "iHear 線上教室錄影";
// A connection not finished within ten minutes is dropped (the owner presses the button again).
export const DRIVE_CONNECT_MS = 10 * 60_000;

export const siteDriveGrantMode = (env: Env = process.env) => env.CLASSROOM_DRIVE_GRANT === "site";

export type DriveConnectFailure = "DENIED" | "NOT_OWNER" | "NOT_CONFIGURED" | "EXCHANGE" | "NO_REFRESH_TOKEN" | "SCOPE" | "FOLDER" | "STORE";
export type SiteGrant = { clientId: string; clientSecret: string; refreshToken: string; folderId: string };
type Connect = { state: string; verifier: string; email: string; origin: string; at: number };
type GrantFact = ClassroomEvent & {
  state: "connected" | "removed";
  sealed?: string;
  scope?: string;
  account?: string | null;
  actor?: string;
  folderId?: string | null;
  folderName?: string | null;
  grantedAt?: number;
  refreshExpiresAt?: number | null;
  removedAt?: number;
  revoked?: boolean | null;
};

export class DriveGrantError extends Error {
  constructor(readonly reason: DriveConnectFailure, message: string) {
    super(message);
  }
}

// --- Sealing ------------------------------------------------------------------------------------
// AES-256-GCM with a key derived from AUTH_SECRET for each purpose ("connect": the connect cookie;
// "token": the stored refresh token). A changed AUTH_SECRET leaves the grant unreadable: the page
// then asks the owner to connect again.
function keyFor(purpose: string, env: Env) {
  const secret = env.AUTH_SECRET || env.NEXTAUTH_SECRET || "";
  if (!secret) throw new DriveGrantError("NOT_CONFIGURED", "AUTH_SECRET is needed to keep the Drive grant");
  return Buffer.from(hkdfSync("sha256", secret, "ihear-classroom-drive-grant", `v1:${purpose}`, 32));
}
export function sealValue(value: unknown, purpose: string, env: Env = process.env) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFor(purpose, env), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), body.toString("base64url"), cipher.getAuthTag().toString("base64url")].join(".");
}
export function unsealValue<T>(text: unknown, purpose: string, env: Env = process.env): T | null {
  if (typeof text !== "string" || text.length > 4000) return null;
  const [version, iv, body, tag, extra] = text.split(".");
  if (version !== "v1" || !iv || !body || !tag || extra !== undefined) return null;
  const key = keyFor(purpose, env);
  try {
    const tagBytes = Buffer.from(tag, "base64url");
    if (tagBytes.length !== 16) return null;
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
    decipher.setAuthTag(tagBytes);
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8")) as T;
  } catch {
    return null;
  }
}

// --- Google's addresses and the site's client --------------------------------------------------
// Google itself, or the local stand-in (tools/recording-pathway/drive-test/mock-drive-server.mjs)
// for tests: no other address is accepted, so a code or a token is never sent anywhere else.
function googleOr(value: string | undefined, google: string, name: string) {
  if (!value) return google;
  if (!/^http:\/\/127\.0\.0\.1:\d{2,5}(\/[A-Za-z0-9/_-]*)?$/.test(value)) throw new DriveGrantError("NOT_CONFIGURED", `${name}: only Google itself or the local stand-in may be named`);
  return value;
}
export function driveGrantEndpoints(env: Env = process.env) {
  return {
    authorize: googleOr(env.CLASSROOM_GOOGLE_AUTH_ENDPOINT, GOOGLE.authorize, "CLASSROOM_GOOGLE_AUTH_ENDPOINT"),
    token: googleOr(env.CLASSROOM_GOOGLE_TOKEN_ENDPOINT, GOOGLE.token, "CLASSROOM_GOOGLE_TOKEN_ENDPOINT"),
    revoke: googleOr(env.CLASSROOM_GOOGLE_REVOKE_ENDPOINT, GOOGLE.revoke, "CLASSROOM_GOOGLE_REVOKE_ENDPOINT"),
    api: googleOr(env.CLASSROOM_GOOGLE_API_BASE, "https://www.googleapis.com", "CLASSROOM_GOOGLE_API_BASE"),
  };
}
function siteClient(env: Env) {
  const clientId = (env.AUTH_GOOGLE_ID || "").trim();
  const clientSecret = (env.AUTH_GOOGLE_SECRET || "").trim();
  if (!clientId || !clientSecret) throw new DriveGrantError("NOT_CONFIGURED", "The site's Google sign-in (AUTH_GOOGLE_ID, AUTH_GOOGLE_SECRET) is not configured");
  return { clientId, clientSecret };
}
export function driveFolderName(env: Env = process.env) {
  const name = (env.CLASSROOM_DRIVE_ROOT_NAME || "").trim();
  return name && name.length <= 100 ? name : DRIVE_FOLDER_NAME;
}

// --- Connecting ---------------------------------------------------------------------------------
// The Google address to send the owner to, and the sealed cookie that lets the return come back
// here: Google's state and the PKCE verifier, who asked and from which origin, and when.
export function startDriveConnect({ origin, email, now = Date.now(), env = process.env }: { origin: string; email: string; now?: number; env?: Env }) {
  const { clientId } = siteClient(env);
  const state = randomBytes(18).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const url = new URL(driveGrantEndpoints(env).authorize);
  const params: Record<string, string> = {
    client_id: clientId,
    redirect_uri: `${origin}${DRIVE_CALLBACK_PATH}`,
    response_type: "code",
    scope: DRIVE_FILE_SCOPE,
    // A refresh token every time, and the account chooser first: the owner picks whose Drive.
    access_type: "offline",
    prompt: "select_account consent",
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  };
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  const connect: Connect = { state, verifier, email, origin, at: now };
  return { url: url.toString(), cookie: sealValue(connect, "connect", env), maxAgeSeconds: DRIVE_CONNECT_MS / 1000 };
}

export function cookieFrom(header: string | null | undefined, name: string) {
  for (const part of String(header ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

// The connection a return belongs to: only with this module's cookie, still fresh, and Google's
// state equal to the one sent. Anything else is not this module's (null: Auth.js answers it).
export function connectOf(url: URL, cookieHeader: string | null | undefined, { env = process.env, now = Date.now() }: { env?: Env; now?: number } = {}) {
  if (url.pathname !== DRIVE_CALLBACK_PATH) return null;
  const value = cookieFrom(cookieHeader, DRIVE_CONNECT_COOKIE);
  if (!value) return null;
  const connect = unsealValue<Connect>(value, "connect", env);
  if (!connect || typeof connect.state !== "string" || typeof connect.verifier !== "string" || typeof connect.origin !== "string" || typeof connect.email !== "string") return null;
  if (!(now - connect.at <= DRIVE_CONNECT_MS && connect.at - now <= 60_000)) return null;
  const state = url.searchParams.get("state");
  return state && state === connect.state ? connect : null;
}

async function tokenAnswer(response: Response) {
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  return body && typeof body === "object" ? body : {};
}

// Google's return, for the owner who asked: the code exchanged (with the verifier), the scopes
// checked (drive.file, and at most the sign-in's identity scopes), the account named, the site's
// folder found or made in its My Drive, who can open it read, and the grant stored. A grant Google
// gave with other scopes is revoked at once and nothing is kept.
export async function finishDriveConnect({ url, connect, principal, store, env = process.env, fetchImpl = globalThis.fetch, now = Date.now() }: {
  url: URL; connect: Connect; principal: { email: string; role: string } | null; store: ClassroomStore; env?: Env; fetchImpl?: typeof fetch; now?: number;
}): Promise<{ ok: true; account: string | null; folderName: string; sharing: string[] } | { ok: false; reason: DriveConnectFailure }> {
  if (!principal || principal.role !== "owner" || principal.email !== connect.email) return { ok: false, reason: "NOT_OWNER" };
  const code = url.searchParams.get("code");
  if (url.searchParams.get("error") || !code) return { ok: false, reason: "DENIED" };
  let client;
  let endpoints;
  try {
    client = siteClient(env);
    endpoints = driveGrantEndpoints(env);
  } catch {
    return { ok: false, reason: "NOT_CONFIGURED" };
  }
  let body: Record<string, unknown>;
  try {
    const response = await fetchImpl(endpoints.token, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: client.clientId, client_secret: client.clientSecret, redirect_uri: `${connect.origin}${DRIVE_CALLBACK_PATH}`, code_verifier: connect.verifier }),
    });
    body = await tokenAnswer(response);
    if (!response.ok) return { ok: false, reason: "EXCHANGE" };
  } catch {
    return { ok: false, reason: "EXCHANGE" };
  }
  const refreshToken = typeof body.refresh_token === "string" ? body.refresh_token : "";
  const accessToken = typeof body.access_token === "string" ? body.access_token : "";
  if (!scopeWithin(body.scope, DRIVE_FILE_SCOPE)) {
    const token = refreshToken || accessToken;
    if (token) await revokeGrant({ token, endpoint: endpoints.revoke, fetchImpl }).catch(() => null);
    return { ok: false, reason: "SCOPE" };
  }
  if (!refreshToken || !accessToken) return { ok: false, reason: "NO_REFRESH_TOKEN" };
  // The fact kept now: its folder may be kept, and the new grant comes after it (a removal can
  // carry a later moment).
  let previous: GrantFact | null;
  try {
    previous = await grantFact(store);
  } catch {
    return { ok: false, reason: "STORE" };
  }
  let folderName = driveFolderName(env);
  let account: string | null = null;
  let folderId: string;
  let problems: string[];
  try {
    const about = new URL(`${endpoints.api}/drive/v3/about`);
    about.searchParams.set("fields", "user(emailAddress)");
    const answer = await fetchImpl(about, { headers: { Authorization: `Bearer ${accessToken}` } });
    const user = answer.ok ? ((await answer.json().catch(() => ({}))) as { user?: { emailAddress?: unknown } }).user : null;
    account = typeof user?.emailAddress === "string" ? user.emailAddress.toLowerCase() : null;
    const drive = createGoogleDrive({ accessToken: async () => accessToken, apiBase: endpoints.api, fetchImpl });
    const kept = await previousFolder(drive, previous, account);
    if (kept) {
      folderId = kept.id;
      if (kept.name) folderName = kept.name;
    } else {
      folderId = await drive.ensureFolder("root", folderName);
    }
    problems = drivePermissionProblems(await drive.permissions(folderId), domainsAllowed(env));
  } catch {
    return { ok: false, reason: "FOLDER" };
  }
  const expiresIn = Number(body.refresh_token_expires_in);
  const at = Math.max(now, (previous?.occurredAt ?? 0) + 1);
  const fact: GrantFact = {
    key: DRIVE_GRANT_KEY, lessonId: DRIVE_GRANT_LESSON, type: GRANT_TYPE, source: "server", state: "connected",
    sealed: sealValue({ refreshToken }, "token", env),
    scope: String(body.scope), account, actor: principal.email, folderId, folderName, grantedAt: now,
    // Google says how long a refresh token lasts only when it is limited (an app still in Testing: 7 days).
    refreshExpiresAt: Number.isFinite(expiresIn) && expiresIn > 0 ? now + expiresIn * 1000 : null,
    occurredAt: at, receivedAt: now,
  };
  try {
    if (!(await store.transaction((tx) => tx.keepLatest(fact)))) return { ok: false, reason: "STORE" };
  } catch {
    return { ok: false, reason: "STORE" };
  }
  return { ok: true, account, folderName, sharing: problems };
}

// The folder the site already files into, kept when the same Google account connects again (also
// after 「中斷連接」): Drive keeps a folder's id when its owner moves it, and a folder the site made
// stays within drive.file wherever it is, so the recordings keep going where she put them. Another
// account, a folder Google no longer has (or keeps in the trash), or no folder kept: none, and the
// site's folder in My Drive is found or made as before. Google not answering stops the connection
// (FOLDER: the owner presses again) rather than switching the recordings to another folder.
type FolderReader = { getFile(id: string): Promise<{ name?: unknown; trashed?: boolean } | null> };
async function previousFolder(drive: FolderReader, previous: GrantFact | null, account: string | null): Promise<{ id: string; name: string | null } | null> {
  const id = typeof previous?.folderId === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(previous.folderId) ? previous.folderId : null;
  const before = typeof previous?.account === "string" ? previous.account.toLowerCase() : null;
  if (!id || !account || before !== account) return null;
  const folder = await drive.getFile(id);
  if (!folder || folder.trashed) return null;
  return { id, name: typeof folder.name === "string" && folder.name.trim() ? folder.name.trim().slice(0, 200) : null };
}

// --- The stored grant -----------------------------------------------------------------------------
async function grantFact(store: ClassroomStore): Promise<GrantFact | null> {
  const facts = (await store.eventsFor([DRIVE_GRANT_LESSON])).filter((event) => event.key === DRIVE_GRANT_KEY && event.type === GRANT_TYPE);
  return (facts.sort((a, b) => b.occurredAt - a.occurredAt)[0] as GrantFact | undefined) ?? null;
}

// The grant for filing: missing, removed or unreadable is DRIVE_AUTH, a blocking filing failure
// (the recording waits, Zoom's copy is kept, and filing resumes once an owner connects again).
export async function siteDriveGrant(store: ClassroomStore, env: Env = process.env): Promise<SiteGrant> {
  const fact = await grantFact(store);
  if (!fact || fact.state !== "connected") throw new FilingError(FAILURE.DRIVE_AUTH, "Google Drive is not connected (an owner connects it on the fixed rooms page)");
  const token = unsealValue<{ refreshToken?: unknown }>(fact.sealed, "token", env);
  if (!token || typeof token.refreshToken !== "string" || !token.refreshToken) throw new FilingError(FAILURE.DRIVE_AUTH, "The stored Drive grant cannot be read (connect Google Drive again)");
  if (!fact.folderId) throw new FilingError(FAILURE.DRIVE_FOLDER_MISSING, "The stored Drive grant names no folder (connect Google Drive again)");
  let client;
  try {
    client = siteClient(env);
  } catch (error) {
    throw new FilingError(FAILURE.DRIVE_AUTH, (error as Error).message);
  }
  return { ...client, refreshToken: token.refreshToken, folderId: String(fact.folderId) };
}

// Access tokens for the site's grant: drive.file, and at most the sign-in's identity scopes.
export function siteTokenProvider(grant: SiteGrant, env: Env = process.env, fetchImpl: typeof fetch = globalThis.fetch): () => Promise<string> {
  return tokenProvider({
    grant: { clientId: grant.clientId, clientSecret: grant.clientSecret, refreshToken: grant.refreshToken },
    fetchImpl, requireScope: DRIVE_FILE_SCOPE, allowIdentityScopes: true, endpoint: driveGrantEndpoints(env).token,
  });
}

export type DriveCheck = {
  token: "ok" | "refused" | "unreachable";
  folder: "ok" | "missing" | "unknown";
  // private: only the owner; people: also named people or groups (allowed); blocked: shared beyond
  // the recording policy (anyone with the link, a whole domain): nothing is filed there.
  sharing: "private" | "people" | "blocked" | "unknown";
  problems: string[];
  sharedWith: number;
  // 2026-12-03: the account's storage as Google reports it (bytes; limit null = no fixed limit), so
  // the owners' card can warn before a recording no longer fits. null: Google did not say.
  space?: { limit: number | null; usage: number } | null;
};
export type DriveGrantView = {
  mode: "site";
  state: "none" | "connected" | "removed";
  account: string | null;
  folderName: string | null;
  folderUrl: string | null;
  grantedAt: string | null;
  refreshExpiresAt: string | null;
  actor: string | null;
  readable: boolean;
  check?: DriveCheck;
};
const iso = (at: unknown) => (typeof at === "number" && Number.isFinite(at) ? new Date(at).toISOString() : null);

// What the owners' page shows: never the token. With `check`, Google is asked now whether the
// grant still works, whether the folder is still there, and who can open it.
export async function driveGrantView(store: ClassroomStore, { check = false, env = process.env, fetchImpl = globalThis.fetch }: { check?: boolean; env?: Env; fetchImpl?: typeof fetch } = {}): Promise<DriveGrantView> {
  const fact = await grantFact(store);
  const connected = fact?.state === "connected";
  const readable = connected && Boolean(unsealValue<{ refreshToken?: unknown }>(fact.sealed, "token", env)?.refreshToken);
  const view: DriveGrantView = {
    mode: "site",
    state: fact ? fact.state : "none",
    account: typeof fact?.account === "string" ? fact.account : null,
    folderName: connected && typeof fact?.folderName === "string" ? fact.folderName : null,
    folderUrl: connected && typeof fact?.folderId === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(fact.folderId) ? `https://drive.google.com/drive/folders/${fact.folderId}` : null,
    grantedAt: connected ? iso(fact?.grantedAt) : null,
    refreshExpiresAt: connected ? iso(fact?.refreshExpiresAt) : null,
    actor: typeof fact?.actor === "string" ? fact.actor : null,
    readable,
  };
  if (check && connected) view.check = await checkDriveGrant(store, { env, fetchImpl });
  return view;
}

export async function checkDriveGrant(store: ClassroomStore, { env = process.env, fetchImpl = globalThis.fetch }: { env?: Env; fetchImpl?: typeof fetch } = {}): Promise<DriveCheck> {
  const unknown = { problems: [] as string[], sharedWith: 0 };
  let grant: SiteGrant;
  try {
    grant = await siteDriveGrant(store, env);
  } catch {
    return { token: "refused", folder: "unknown", sharing: "unknown", ...unknown };
  }
  const accessToken = siteTokenProvider(grant, env, fetchImpl);
  try {
    await accessToken();
  } catch (error) {
    return { token: (error as { code?: string })?.code === FAILURE.DRIVE_AUTH ? "refused" : "unreachable", folder: "unknown", sharing: "unknown", ...unknown };
  }
  const drive = createGoogleDrive({ accessToken, apiBase: driveGrantEndpoints(env).api, fetchImpl });
  // The same question the filing asks before every upload (it refuses one that does not fit).
  const space = await drive.quota().then((quota: { limit: number | null; usage: number }) => ({ limit: quota.limit, usage: quota.usage }), () => null);
  let folder;
  try {
    folder = await drive.getFile(grant.folderId);
  } catch {
    return { token: "ok", folder: "unknown", sharing: "unknown", ...unknown, space };
  }
  if (!folder || folder.trashed) return { token: "ok", folder: "missing", sharing: "unknown", ...unknown, space };
  try {
    const permissions = (await drive.permissions(grant.folderId)) as { role: string }[];
    const problems = drivePermissionProblems(permissions, domainsAllowed(env)) as string[];
    const sharedWith = permissions.filter((entry) => entry.role !== "owner").length;
    return { token: "ok", folder: "ok", sharing: problems.length ? "blocked" : sharedWith ? "people" : "private", problems, sharedWith, space };
  } catch {
    return { token: "ok", folder: "ok", sharing: "unknown", ...unknown, space };
  }
}

// An owner's 「中斷連接」: Google is asked to revoke the grant (the site can no longer reach the
// Drive), and the stored token is replaced by a removal fact. The folder and its recordings stay;
// the removal remembers which folder it was, so the same account connecting again keeps it.
export async function disconnectDrive(store: ClassroomStore, { actor, env = process.env, fetchImpl = globalThis.fetch, now = Date.now() }: { actor: string; env?: Env; fetchImpl?: typeof fetch; now?: number }) {
  const fact = await grantFact(store);
  const token = fact?.state === "connected" ? unsealValue<{ refreshToken?: unknown }>(fact.sealed, "token", env) : null;
  let revoked: boolean | null = null;
  if (token && typeof token.refreshToken === "string") {
    try {
      const status = await revokeGrant({ token: token.refreshToken, endpoint: driveGrantEndpoints(env).revoke, fetchImpl });
      revoked = status === 200;
    } catch {
      revoked = false;
    }
  }
  const removal: GrantFact = {
    key: DRIVE_GRANT_KEY, lessonId: DRIVE_GRANT_LESSON, type: GRANT_TYPE, source: "server", state: "removed",
    account: typeof fact?.account === "string" ? fact.account : null, actor, removedAt: now, revoked, occurredAt: Math.max(now, (fact?.occurredAt ?? 0) + 1), receivedAt: now,
    ...(typeof fact?.folderId === "string" ? { folderId: fact.folderId, folderName: typeof fact.folderName === "string" ? fact.folderName : null } : {}),
  };
  await store.transaction((tx) => tx.keepLatest(removal));
  return { revoked };
}
