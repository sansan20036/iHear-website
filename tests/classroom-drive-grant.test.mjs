import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

vi.mock("../auth.js", () => ({ auth: vi.fn(), handlers: { GET: vi.fn(async () => new Response("authjs", { status: 200 })), POST: vi.fn() } }));
vi.mock("../lib/admin-store", () => ({ findAdminAccount: vi.fn(), appendAdminActivity: vi.fn() }));

import { auth, handlers } from "../auth.js";
import { appendAdminActivity, findAdminAccount } from "../lib/admin-store";
import { FAILURE, FilingError, fileRecording, processJobs } from "../tools/recording-pathway/classroom/recording-filing.mjs";
import { storeEvent } from "../tools/recording-pathway/classroom/webhook-ingest.mjs";
import { DRIVE_FILE_SCOPE, scopeWithin } from "../tools/recording-pathway/drive-test/oauth.mjs";
import { startMockDrive } from "../tools/recording-pathway/drive-test/mock-drive-server.mjs";
import { createClassroomStore, syntheticContent } from "../tools/recording-pathway/test/fake-classroom-store.mjs";

// 2026-11-29 (「老師本人授權」): the site's own Drive grant, end to end against the local stand-in
// of Google's sign-in and Drive (mock-drive-server.mjs, 127.0.0.1): an owner's 「連接 Google Drive」
// (the admin route answers Google's address and a sealed cookie), Google's return at the sign-in
// route's address (only with that cookie and Google's state; anything else is Auth.js's), the
// grant kept sealed in the store with the folder the site made, recordings filed there, the
// owners' checks (expired grant, folder gone, folder opened to anyone) and 「中斷連接」.
// Synthetic only: no Google account, credential or network.

const OWNER = "drive-owner@example.test";
const OTHER_OWNER = "drive-owner-2@example.test";
const EDITOR = "drive-editor@example.test";
const ORIGIN = "http://localhost:3000";
const directory = await mkdtemp(path.join(os.tmpdir(), "ihear-drive-grant-"));
const mock = await startMockDrive({ account: "Teacher.Drive@example.test", pageSize: 2 });
const ENV = {
  AUTH_OWNER_EMAILS: [OWNER, OTHER_OWNER].join(","), AUTH_SECRET: "drive-grant-test-secret-only",
  AUTH_GOOGLE_ID: "mock-site-client.apps.googleusercontent.com", AUTH_GOOGLE_SECRET: "mock-site-not-secret",
  CLASSROOM_DRIVE_GRANT: "site", CLASSROOM_DRIVE: "google",
  CLASSROOM_GOOGLE_AUTH_ENDPOINT: mock.endpoints.authorize, CLASSROOM_GOOGLE_TOKEN_ENDPOINT: mock.endpoints.token,
  CLASSROOM_GOOGLE_REVOKE_ENDPOINT: mock.endpoints.revoke, CLASSROOM_GOOGLE_API_BASE: mock.url,
  IHEAR_FORCE_FILE_STORE: "1", IHEAR_TEST_DATA_DIR: directory, POSTGRES_URL: "", DATABASE_URL: "", VERCEL: "", VERCEL_ENV: "", NETLIFY: "",
};
for (const [name, value] of Object.entries(ENV)) vi.stubEnv(name, value);

const grant = await import("../lib/classroom-drive-grant");
const { classroomStore } = await import("../lib/classroom-store");
const { classroomDrive, googleClassroomDrive } = await import("../lib/classroom-drive");
const driveRoute = await import("../app/api/admin/classrooms/drive/route");
const authRoute = await import("../app/api/auth/[...nextauth]/route.js");

afterAll(async () => {
  vi.unstubAllEnvs();
  await mock.close();
  await rm(directory, { recursive: true, force: true });
});
beforeEach(() => {
  vi.clearAllMocks();
  auth.mockResolvedValue(null);
  findAdminAccount.mockImplementation(async (email) => (email === EDITOR ? { email, enabled: true } : null));
  appendAdminActivity.mockResolvedValue(undefined);
});

const signedIn = (email) => auth.mockResolvedValue(email ? { user: { email } } : null);
const post = (body, email = OWNER) => {
  signedIn(email);
  return driveRoute.POST(new Request(`${ORIGIN}/api/admin/classrooms/drive`, { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify(body) }));
};
const read = async (check = false, email = OWNER) => {
  signedIn(email);
  return driveRoute.GET(new Request(`${ORIGIN}/api/admin/classrooms/drive${check ? "?check=1" : ""}`));
};
const folders = () => [...mock.files.values()].filter((file) => !file.trashed && file.mimeType === "application/vnd.google-apps.folder");

// The owner presses 「連接 Google Drive」: the route's answer, Google's consent (the stand-in says
// yes at once), and the browser's return to the sign-in route with the cookie (and, as always, the
// site's own session cookie).
async function connect({ pressedBy = OWNER, returnsAs = pressedBy, changeReturn = (url) => url } = {}) {
  const pressed = await post({ action: "connect" }, pressedBy);
  expect(pressed.status).toBe(200);
  const { url } = await pressed.json();
  const cookie = pressed.cookies.get(grant.DRIVE_CONNECT_COOKIE);
  const consent = await fetch(url, { redirect: "manual" });
  const back = changeReturn(new URL(consent.headers.get("location")));
  signedIn(returnsAs);
  const returned = await authRoute.GET(new Request(back, { headers: { cookie: `authjs.session-token=session; ${grant.DRIVE_CONNECT_COOKIE}=${cookie.value}` } }), {});
  return { asked: new URL(url), cookie, returned };
}

describe("the site's own Drive grant (CLASSROOM_DRIVE_GRANT=site)", () => {
  test("sealing: a sealed value opens only with the same purpose and secret, untouched", () => {
    const sealed = grant.sealValue({ refreshToken: "r-1" }, "token", ENV);
    expect(sealed).not.toContain("r-1");
    expect(grant.unsealValue(sealed, "token", ENV)).toEqual({ refreshToken: "r-1" });
    expect(grant.unsealValue(sealed, "connect", ENV)).toBeNull();
    expect(grant.unsealValue(sealed, "token", { ...ENV, AUTH_SECRET: "another-secret" })).toBeNull();
    const [version, iv, body, tag] = sealed.split(".");
    const flipped = `${body.slice(0, -2)}${body.at(-2) === "A" ? "B" : "A"}${body.at(-1)}`;
    expect(grant.unsealValue([version, iv, flipped, tag].join("."), "token", ENV)).toBeNull();
    // A 12-byte prefix of the real tag (GCM would accept it unless the length is checked).
    expect(grant.unsealValue([version, iv, body, tag.slice(0, 16)].join("."), "token", ENV)).toBeNull();
    expect(() => grant.sealValue({}, "token", { ...ENV, AUTH_SECRET: "" })).toThrow(/AUTH_SECRET/);
  });

  test("scopes: drive.file is needed, and nothing but the sign-in's identity scopes may come with it", () => {
    expect(scopeWithin(DRIVE_FILE_SCOPE, DRIVE_FILE_SCOPE)).toBe(true);
    expect(scopeWithin(`openid ${DRIVE_FILE_SCOPE} https://www.googleapis.com/auth/userinfo.email`, DRIVE_FILE_SCOPE)).toBe(true);
    expect(scopeWithin("openid email profile", DRIVE_FILE_SCOPE)).toBe(false);
    expect(scopeWithin(`${DRIVE_FILE_SCOPE} https://www.googleapis.com/auth/drive`, DRIVE_FILE_SCOPE)).toBe(false);
    expect(scopeWithin(`${DRIVE_FILE_SCOPE} https://www.googleapis.com/auth/drive.readonly`, DRIVE_FILE_SCOPE)).toBe(false);
    expect(scopeWithin("", DRIVE_FILE_SCOPE)).toBe(false);
  });

  test("before anyone connects: owners see 「還沒有連接」, editors and visitors get nothing, and filing waits (DRIVE_AUTH)", async () => {
    const answer = await read();
    expect(answer.status).toBe(200);
    expect((await answer.json()).drive).toMatchObject({ mode: "site", state: "none", account: null, folderUrl: null });
    expect((await read(false, EDITOR)).status).toBe(403);
    expect((await read(false, null)).status).toBe(403);
    expect((await post({ action: "connect" }, EDITOR)).status).toBe(403);
    const error = await classroomDrive().quota().catch((caught) => caught);
    expect([error instanceof FilingError, error.code]).toEqual([true, FAILURE.DRIVE_AUTH]);
  });

  test("「連接 Google Drive」 asks Google for drive.file alone, with PKCE, the account chooser and a refresh token; the cookie is sealed and only for the return address", async () => {
    const pressed = await post({ action: "connect" });
    const { url } = await pressed.json();
    const asked = new URL(url);
    expect(asked.origin + asked.pathname).toBe(mock.endpoints.authorize);
    expect(Object.fromEntries(asked.searchParams)).toMatchObject({
      client_id: ENV.AUTH_GOOGLE_ID, redirect_uri: `${ORIGIN}/api/auth/callback/google`, response_type: "code", scope: DRIVE_FILE_SCOPE,
      access_type: "offline", prompt: "select_account consent", code_challenge_method: "S256",
    });
    expect(asked.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(asked.searchParams.has("include_granted_scopes")).toBe(false);
    const cookie = pressed.cookies.get(grant.DRIVE_CONNECT_COOKIE);
    expect(cookie).toMatchObject({ path: "/api/auth/callback/google", httpOnly: true, sameSite: "lax", maxAge: 600 });
    expect(cookie.value).not.toContain(OWNER);
    expect(appendAdminActivity).toHaveBeenCalledWith(expect.objectContaining({ actorEmail: OWNER, action: "classroom.drive_connect_started" }));
  });

  test("Google's return finishes the connection for the owner who asked: the folder 「iHear 線上教室錄影」 is made in that account's My Drive, the grant is kept sealed, and the owner is sent back", async () => {
    const { returned } = await connect();
    expect(returned.status).toBe(303);
    expect(returned.headers.get("location")).toBe(`${ORIGIN}/admin/classrooms/rooms?drive=connected`);
    expect(returned.cookies.get(grant.DRIVE_CONNECT_COOKIE)).toMatchObject({ value: "", maxAge: 0 });
    expect(handlers.GET).not.toHaveBeenCalled();
    expect(folders().filter((folder) => folder.name === "iHear 線上教室錄影")).toMatchObject([{ parentId: "root" }]);
    const view = (await (await read(true)).json()).drive;
    expect(view).toMatchObject({ state: "connected", account: "teacher.drive@example.test", folderName: "iHear 線上教室錄影", readable: true, actor: OWNER, check: { token: "ok", folder: "ok", sharing: "private", problems: [] } });
    expect(view.folderUrl).toMatch(/^https:\/\/drive\.google\.com\/drive\/folders\/mock-file-\d+$/);
    // 2026-12-03: the check also says how much room the account has (the stand-in: 15 GB, nothing filed yet).
    expect(view.check.space).toEqual({ limit: 15 * 1024 ** 3, usage: 0 });
    // The stored fact holds the token sealed, never in the clear, and the owners' view never shows it.
    const stored = (await classroomStore().eventsFor([grant.DRIVE_GRANT_LESSON])).filter((event) => event.key === grant.DRIVE_GRANT_KEY);
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toMatch(/mock-refresh-|mock-access-/);
    expect(JSON.stringify(view)).not.toMatch(/mock-refresh-|mock-access-|sealed/);
    expect(appendAdminActivity).toHaveBeenCalledWith(expect.objectContaining({ actorEmail: OWNER, action: "classroom.drive_connected" }));
  });

  test("a recording is filed under the connected folder (month, then lesson), with a fresh access token from the kept grant", async () => {
    const START = Date.parse("2026-12-01T02:00:00Z");
    const MIN = 60_000;
    const lesson = {
      id: "L-TEST-SG1", code: "TEST-SG1", date: "2026-12-01", startsAt: new Date(START).toISOString(), endsAt: new Date(START + 60 * MIN).toISOString(),
      participants: [{ id: "P-TEST-T01", code: "TEST-T01", role: "tutor" }, { id: "P-TEST-S01", code: "TEST-S01", role: "student" }],
    };
    const store = createClassroomStore({ lessons: [lesson] });
    await store.transaction((tx) => storeEvent(tx, { source: "server", type: "server.recording_eligibility", lessonId: lesson.id, occurredAt: START - 15 * MIN, receivedAt: START - 15 * MIN, key: "decide", eligible: true }));
    await store.transaction((tx) => storeEvent(tx, {
      source: "zoom_api", type: "session.recording_completed", provider: "synthetic", lessonId: lesson.id, providerSessionId: "s-1", occurredAt: START + 59 * MIN, receivedAt: START + 70 * MIN, key: "session.recording_completed:s-1:SYN-SG-1",
      files: [{ providerFileId: "SYN-SG-1", kind: "composite", extension: "mp4", size: 300_000, status: "completed", recordingStart: START + MIN, recordingEnd: START + 59 * MIN }],
    }));
    const drive = classroomDrive();
    const results = (await processJobs({
      store, now: START + 71 * MIN, workerId: "w", handlers: {
        file_recording: (input) => fileRecording({ store, drive, download: async (record, { start, end }) => syntheticContent(record.providerFileId, start, end), rootFolderId: drive.rootFolderId, options: { chunkBytes: 256 * 1024 }, ...input }),
        delete_vendor_copy: async ({ job, leaseVersion }) => ({ status: (await store.completeJob({ jobId: job.id, leaseVersion })) ? "DONE" : "LEASE_LOST" }),
      },
    })).filter((result) => String(result.jobId).startsWith("file:"));
    expect(results.map((result) => result.status)).toEqual(["STORED"]);
    const root = folders().find((folder) => folder.name === "iHear 線上教室錄影");
    const video = [...mock.files.values()].find((file) => file.appProperties?.providerFileId === "SYN-SG-1");
    const lessonFolder = mock.files.get(video.parentId);
    expect(mock.files.get(lessonFolder.parentId)).toMatchObject({ name: "[iHear] 12.2026.Zoom Recordings", parentId: root.id });
  });

  test("returns that are not the connection's are Auth.js's: no cookie, another state, a stale cookie, another path", async () => {
    signedIn(OWNER);
    const pressed = await post({ action: "connect" });
    const cookie = pressed.cookies.get(grant.DRIVE_CONNECT_COOKIE).value;
    const state = new URL((await pressed.json()).url).searchParams.get("state");
    const tries = [
      [`${ORIGIN}/api/auth/callback/google?code=c&state=${state}`, ""],
      [`${ORIGIN}/api/auth/callback/google?code=c&state=another`, `${grant.DRIVE_CONNECT_COOKIE}=${cookie}`],
      [`${ORIGIN}/api/auth/session`, `${grant.DRIVE_CONNECT_COOKIE}=${cookie}`],
      [`${ORIGIN}/api/auth/callback/google?code=c&state=${state}`, `${grant.DRIVE_CONNECT_COOKIE}=not-sealed`],
    ];
    for (const [url, header] of tries) {
      handlers.GET.mockClear();
      const answer = await authRoute.GET(new Request(url, { headers: { cookie: header } }), {});
      expect([answer.status, await answer.text()]).toEqual([200, "authjs"]);
      expect(handlers.GET).toHaveBeenCalledTimes(1);
    }
    const url = new URL(`${ORIGIN}/api/auth/callback/google?code=c&state=${state}`);
    expect(grant.connectOf(url, `${grant.DRIVE_CONNECT_COOKIE}=${cookie}`, { env: ENV })).toMatchObject({ email: OWNER, origin: ORIGIN });
    expect(grant.connectOf(url, `${grant.DRIVE_CONNECT_COOKIE}=${cookie}`, { env: ENV, now: Date.now() + grant.DRIVE_CONNECT_MS + 1000 })).toBeNull();
  });

  test("only the owner who pressed may finish, Google's refusal changes nothing, and a grant with other scopes is revoked and not kept", async () => {
    const before = JSON.stringify(await classroomStore().eventsFor([grant.DRIVE_GRANT_LESSON]));
    // Signed in as another owner (or not at all) when Google sends the browser back.
    for (const returnsAs of [OTHER_OWNER, null]) {
      const { returned } = await connect({ returnsAs });
      expect(returned.headers.get("location")).toBe(`${ORIGIN}/admin/classrooms/rooms?drive=not_owner`);
    }
    // The owner pressed 取消 at Google.
    const denied = await connect({ changeReturn: (url) => { url.searchParams.delete("code"); url.searchParams.set("error", "access_denied"); return url; } });
    expect(denied.returned.headers.get("location")).toBe(`${ORIGIN}/admin/classrooms/rooms?drive=denied`);
    expect(JSON.stringify(await classroomStore().eventsFor([grant.DRIVE_GRANT_LESSON]))).toBe(before);
    // Google answering the exchange with a broader scope: revoked at once, nothing kept.
    const wide = async (url, init) => {
      const response = await fetch(url, init);
      if (!String(url).endsWith("/token") || !String(init?.body).includes("authorization_code")) return response;
      const body = await response.json();
      return new Response(JSON.stringify({ ...body, scope: `${body.scope} https://www.googleapis.com/auth/drive` }), { status: response.status, headers: { "content-type": "application/json" } });
    };
    signedIn(OWNER);
    const pressed = await post({ action: "connect" });
    const cookie = pressed.cookies.get(grant.DRIVE_CONNECT_COOKIE).value;
    const back = new URL((await fetch((await pressed.json()).url, { redirect: "manual" })).headers.get("location"));
    const connectData = grant.connectOf(back, `${grant.DRIVE_CONNECT_COOKIE}=${cookie}`, { env: ENV });
    const revokesBefore = mock.log.filter((entry) => entry.path === "/revoke").length;
    const result = await grant.finishDriveConnect({ url: back, connect: connectData, principal: { email: OWNER, role: "owner" }, store: classroomStore(), env: ENV, fetchImpl: wide });
    expect(result).toEqual({ ok: false, reason: "SCOPE" });
    expect(mock.log.filter((entry) => entry.path === "/revoke").length).toBe(revokesBefore + 1);
    expect(JSON.stringify(await classroomStore().eventsFor([grant.DRIVE_GRANT_LESSON]))).toBe(before);
  });

  test("reconnecting replaces the kept grant (one fact) and finds the site's folder again instead of making a second", async () => {
    const { returned } = await connect();
    expect(returned.headers.get("location")).toBe(`${ORIGIN}/admin/classrooms/rooms?drive=connected`);
    expect(folders().filter((folder) => folder.name === "iHear 線上教室錄影")).toHaveLength(1);
    expect((await classroomStore().eventsFor([grant.DRIVE_GRANT_LESSON])).filter((event) => event.key === grant.DRIVE_GRANT_KEY)).toHaveLength(1);
  });

  test("the owners' check says when the folder is opened to anyone (nothing is filed there), shared with people, or gone", async () => {
    const root = folders().find((folder) => folder.name === "iHear 線上教室錄影");
    root.sharing = [{ type: "anyone", role: "reader" }];
    expect((await (await read(true)).json()).drive.check).toMatchObject({ token: "ok", folder: "ok", sharing: "blocked", problems: ["PUBLIC_LINK"] });
    root.sharing = [{ type: "user", role: "reader", emailAddress: "parent@example.test" }];
    expect((await (await read(true)).json()).drive.check).toMatchObject({ sharing: "people", sharedWith: 1, problems: [] });
    root.sharing = [];
    root.trashed = true;
    expect((await (await read(true)).json()).drive.check).toMatchObject({ token: "ok", folder: "missing" });
    root.trashed = false;
  });

  test("「中斷連接」 revokes the grant at Google and forgets it: filing waits again (DRIVE_AUTH), the folder stays; connecting again works", async () => {
    const answer = await post({ action: "disconnect" });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toMatchObject({ ok: true, revoked: true, drive: { state: "removed", folderUrl: null } });
    const stored = (await classroomStore().eventsFor([grant.DRIVE_GRANT_LESSON])).filter((event) => event.key === grant.DRIVE_GRANT_KEY);
    expect(stored).toMatchObject([{ state: "removed", actor: OWNER }]);
    expect(stored[0].sealed).toBeUndefined();
    const error = await classroomDrive().quota().catch((caught) => caught);
    expect([error instanceof FilingError, error.code]).toEqual([true, FAILURE.DRIVE_AUTH]);
    expect(folders().filter((folder) => folder.name === "iHear 線上教室錄影")).toHaveLength(1);
    const { returned } = await connect();
    expect(returned.headers.get("location")).toBe(`${ORIGIN}/admin/classrooms/rooms?drive=connected`);
    expect((await (await read(true)).json()).drive).toMatchObject({ state: "connected", check: { token: "ok", sharing: "private" } });
  });

  // 2026-12-01 (the user: 重新連接沿用原資料夾): the teacher moves the site's folder into a folder of
  // her own; the weekly 「重新連接」 (Google's Testing grants last 7 days) must keep filing there.
  test("connecting again with the same account keeps the folder the recordings go to, also after she moved and renamed it and after 「中斷連接」; another account or a trashed folder get the site's folder in My Drive, and Google not answering changes nothing", async () => {
    const FOLDER_TYPE = "application/vnd.google-apps.folder";
    const keptFolder = async () => (await grant.siteDriveGrant(classroomStore(), ENV)).folderId;
    const keptFact = async () => (await classroomStore().eventsFor([grant.DRIVE_GRANT_LESSON])).find((event) => event.key === grant.DRIVE_GRANT_KEY);
    const site = mock.files.get(await keptFolder());
    mock.files.set("her-own-folder", { id: "her-own-folder", name: "老師自己的資料夾", parentId: "root", mimeType: FOLDER_TYPE, appProperties: {}, size: 0, md5: null, createdTime: Date.now() - 60_000, trashed: false });
    Object.assign(site, { parentId: "her-own-folder", name: "iHear 錄影（搬過）" });

    const again = await connect();
    expect(again.returned.headers.get("location")).toBe(`${ORIGIN}/admin/classrooms/rooms?drive=connected`);
    expect(await keptFolder()).toBe(site.id);
    expect(folders().filter((folder) => folder.parentId === "root" && folder.name === "iHear 線上教室錄影")).toHaveLength(0);
    expect((await (await read(true)).json()).drive).toMatchObject({ state: "connected", folderName: "iHear 錄影（搬過）", folderUrl: `https://drive.google.com/drive/folders/${site.id}`, check: { folder: "ok", sharing: "private" } });
    // Her folder opened to anyone with the link reaches the moved folder too: the check says so (and filing refuses).
    mock.files.get("her-own-folder").sharing = [{ type: "anyone", role: "reader" }];
    expect((await (await read(true)).json()).drive.check).toMatchObject({ sharing: "blocked", problems: ["PUBLIC_LINK"] });
    mock.files.get("her-own-folder").sharing = [];

    // 「中斷連接」 remembers the folder (not shown while disconnected); connecting again keeps it.
    expect(await (await post({ action: "disconnect" })).json()).toMatchObject({ drive: { state: "removed", folderUrl: null, folderName: null } });
    expect(await keptFact()).toMatchObject({ state: "removed", folderId: site.id });
    await connect();
    expect(await keptFolder()).toBe(site.id);

    // Google not answering about the kept folder: the connection stops (FOLDER), nothing kept changes.
    const before = JSON.stringify(await classroomStore().eventsFor([grant.DRIVE_GRANT_LESSON]));
    const silent = async (url, init) => (new URL(String(url)).pathname === `/drive/v3/files/${site.id}` && (init?.method ?? "GET") === "GET"
      ? new Response(JSON.stringify({ error: { code: 500, message: "backendError", errors: [{ reason: "backendError" }] } }), { status: 500, headers: { "content-type": "application/json" } })
      : fetch(url, init));
    signedIn(OWNER);
    const pressed = await post({ action: "connect" });
    const cookie = pressed.cookies.get(grant.DRIVE_CONNECT_COOKIE).value;
    const back = new URL((await fetch((await pressed.json()).url, { redirect: "manual" })).headers.get("location"));
    const connectData = grant.connectOf(back, `${grant.DRIVE_CONNECT_COOKIE}=${cookie}`, { env: ENV });
    expect(await grant.finishDriveConnect({ url: back, connect: connectData, principal: { email: OWNER, role: "owner" }, store: classroomStore(), env: ENV, fetchImpl: silent })).toEqual({ ok: false, reason: "FOLDER" });
    expect(JSON.stringify(await classroomStore().eventsFor([grant.DRIVE_GRANT_LESSON]))).toBe(before);

    // The kept grant was another account's: the new account's own folder in its My Drive.
    const fact = await keptFact();
    await classroomStore().transaction((tx) => tx.keepLatest({ ...fact, account: "someone.else@example.test", occurredAt: fact.occurredAt + 1 }));
    await connect();
    const own = await keptFolder();
    expect(own).not.toBe(site.id);
    expect(mock.files.get(own)).toMatchObject({ name: "iHear 線上教室錄影", parentId: "root", trashed: false });

    // The kept folder is in the trash: a new one in My Drive (the trashed one is left as it is).
    mock.files.get(own).trashed = true;
    await connect();
    const fresh = await keptFolder();
    expect([fresh === own, fresh === site.id]).toEqual([false, false]);
    expect(mock.files.get(fresh)).toMatchObject({ name: "iHear 線上教室錄影", parentId: "root", trashed: false });
    expect((await (await read(true)).json()).drive).toMatchObject({ state: "connected", folderName: "iHear 線上教室錄影", check: { token: "ok", folder: "ok", sharing: "private" } });
  });

  test("a revoked or expired grant reads 「授權已經失效」 in the check and pauses filing (DRIVE_AUTH)", async () => {
    // Revoked behind the site's back (the owner removed the app in her Google account, or 7 days passed in Testing).
    const kept = await grant.siteDriveGrant(classroomStore(), ENV);
    await fetch(mock.endpoints.revoke, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: kept.refreshToken }) });
    expect((await (await read(true)).json()).drive.check).toMatchObject({ token: "refused" });
    const error = await googleClassroomDrive(ENV, { siteGrant: () => grant.siteDriveGrant(classroomStore(), ENV) }).quota().catch((caught) => caught);
    expect([error instanceof FilingError, error.code]).toEqual([true, FAILURE.DRIVE_AUTH]);
  });

  test("on a hosted site the site grant is allowed; without CLASSROOM_DRIVE_GRANT=site the card's API is not there", async () => {
    expect(() => googleClassroomDrive({ ...ENV, VERCEL: "1", VERCEL_ENV: "production" }, { siteGrant: async () => { throw new Error("not used"); } })).not.toThrow();
    expect(() => googleClassroomDrive({ ...ENV, VERCEL: "1", VERCEL_ENV: "production" })).toThrow(/needs the classroom store/);
    expect(() => googleClassroomDrive({ ...ENV, CLASSROOM_DRIVE_GRANT: "", VERCEL: "1", VERCEL_ENV: "production" })).toThrow(/local recording test/);
    vi.stubEnv("CLASSROOM_DRIVE_GRANT", "");
    try {
      expect((await read()).status).toBe(404);
      expect((await post({ action: "connect" })).status).toBe(404);
    } finally {
      vi.stubEnv("CLASSROOM_DRIVE_GRANT", "site");
    }
  });
});
