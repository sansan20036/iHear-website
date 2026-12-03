// Recording watch on PostgreSQL (2026-12-04): the draft tables (db/recording-watch/032…, on top of
// what production has: the migrations up to 030 and the room channel's 031) and the PostgreSQL
// outbox, on a localhost-only disposable PostgreSQL. It never loads .env, never uses an inherited
// database address and never reaches a hosted database. Synthetic data only.
//
//   RECORDING_WATCH_PG=1 node --test tests/recording-watch/postgres.test.mjs
// starts postgres:17-alpine in Docker (the image must be on this computer already: it is never
// pulled here) on a random localhost port, and removes it afterwards. Without Docker:
//   RECORDING_WATCH_PG_URL=postgres://user:password@127.0.0.1:<port>/<database>
// an EMPTY database of your own on this computer (anything else is refused). The cases that need a
// second connection at the same time are skipped, and say so, when that server takes only one.
// Without either, the file says so and does nothing.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';

import postgres from 'postgres';

import { HOUR_MS, MINUTE_MS } from '../../lib/recording-watch/plan.mjs';
import { idempotencyKeyOf } from '../../lib/recording-watch/send.mjs';
import { createPostgresStore } from '../../lib/recording-watch/store-postgres.mjs';
import { runRecordingWatch } from '../../lib/recording-watch/watch.mjs';
import { ENV, T, anomaly, classroomOf, fileRow, lessonAt, mailService } from './fakes.mjs';
import { STORE_CONTRACT } from './store-contract.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const viaDocker = process.env.RECORDING_WATCH_PG === '1';
const givenUrl = process.env.RECORDING_WATCH_PG_URL || '';
const TABLES = ['classroom_notices', 'classroom_recording_watch'];

if (!viaDocker && !givenUrl) {
  test('Recording watch on PostgreSQL: not run (set RECORDING_WATCH_PG=1 with Docker and the postgres:17-alpine image, or RECORDING_WATCH_PG_URL to an empty local database)', { skip: true }, () => {});
} else {
  const container = `ihear-recording-watch-${randomUUID()}`;
  const password = 'isolated-recording-watch-test-only';
  const docker = args => execFileSync('docker', args, { encoding: 'utf8', windowsHide: true, timeout: 60_000, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  const up = readFileSync(path.join(ROOT, 'db', 'recording-watch', '032_classroom_recording_watch.sql'), 'utf8');
  const down = readFileSync(path.join(ROOT, 'db', 'recording-watch', '032_classroom_recording_watch.down.sql'), 'utf8');
  let url = '', started = false, sql = null, several = false;
  const clients = [];
  const connect = () => { const client = postgres(url, { ssl: false, max: 1, prepare: false, connect_timeout: 5, idle_timeout: 5, onnotice: () => {} }); clients.push(client); return client; };
  const tablesNow = async () => (await sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ${sql(TABLES)} ORDER BY 1`).map(row => row.table_name);
  const empty = async () => { await sql`TRUNCATE public.classroom_notices, public.classroom_recording_watch`; };
  const withSeveral = (name, body) => test(name, async context => {
    if (!several) { context.skip('this server takes one connection at a time; run with Docker for this case'); return; }
    await body();
  });

  before(async () => {
    if (viaDocker) {
      docker(['run', '--detach', '--pull=never', '--name', container, '--label', 'ihear-test=recording-watch', '-p', '127.0.0.1::5432', '-e', `POSTGRES_PASSWORD=${password}`, 'postgres:17-alpine']);
      started = true;
      const port = docker(['port', container, '5432/tcp']).match(/^127\.0\.0\.1:(\d+)$/m)?.[1];
      if (!port) throw new Error('Expected a localhost-only PostgreSQL port');
      url = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`;
    } else {
      const given = new URL(givenUrl);
      if (!['127.0.0.1', 'localhost', '[::1]'].includes(given.hostname)) throw new Error('RECORDING_WATCH_PG_URL must be a database on this computer');
      url = givenUrl;
    }
    sql = connect();
    let ready = false;
    for (let attempt = 0; attempt < 60 && !ready; attempt += 1) {
      try { await sql`SELECT 1`; ready = true; } catch { await new Promise(resolve => { setTimeout(resolve, 500); }); }
    }
    if (!ready) throw new Error('The disposable PostgreSQL did not become ready');
    const [{ tables }] = await sql`SELECT count(*)::int AS tables FROM information_schema.tables WHERE table_schema = 'public'`;
    if (tables !== 0) throw new Error('The database is not empty: this test only builds its own');
    // Today's production structure: every migration up to 030, in order, then the room channel's 031.
    const files = readdirSync(path.join(ROOT, 'db', 'migrations')).filter(name => /^\d+_[a-z0-9_]+\.sql$/i.test(name) && name.split('_', 1)[0] <= '030').sort();
    assert.equal(files.at(-1).split('_', 1)[0], '030');
    assert.equal(readdirSync(path.join(ROOT, 'db', 'migrations')).some(name => /^03[12]_/.test(name)), false, 'the drafts are not among the migrations the runner applies');
    for (const name of files) await sql.begin(tx => tx.unsafe(readFileSync(path.join(ROOT, 'db', 'migrations', name), 'utf8')));
    await sql.begin(tx => tx.unsafe(readFileSync(path.join(ROOT, 'db', 'room-channel', '031_classroom_room_channel.sql'), 'utf8')));
    await sql.begin(tx => tx.unsafe(up));
    // Does this server take a second connection while the first is open?
    const probe = connect();
    several = await Promise.race([probe`SELECT 1`.then(() => true, () => false), new Promise(resolve => { setTimeout(() => resolve(false), 3_000); })]);
    await probe.end({ timeout: 1 }).catch(() => undefined);
  });
  after(async () => {
    await Promise.all(clients.map(client => client.end({ timeout: 5 }).catch(() => undefined)));
    if (started) { try { docker(['rm', '--force', '--volumes', container]); } catch { /* reported by the CI job's leftover listing */ } }
  });

  test('PG-1: the draft adds two protected tables, names no other table, applies twice the same, and its down file takes exactly them away', async () => {
    assert.deepEqual(await tablesNow(), TABLES);
    const open = await sql`SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname IN ${sql(TABLES)} AND relkind = 'r' AND NOT relrowsecurity`;
    assert.deepEqual(open.map(row => row.relname), [], 'row level security is on for both tables');
    const keys = await sql`SELECT c.conname FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid WHERE c.contype = 'f' AND (t.relname IN ${sql(TABLES)} OR c.confrelid IN (SELECT oid FROM pg_class WHERE relname IN ${sql(TABLES)}))`;
    assert.deepEqual(keys.map(row => row.conname), [], 'no foreign keys, either way');
    const everything = async () => (await sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`).map(row => row.table_name);
    const shape = async () => (await sql`SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name IN ${sql(TABLES)} ORDER BY 1, ordinal_position`).map(row => Object.values(row).join(' '));
    const first = await shape();
    const all = await everything();
    await sql.begin(tx => tx.unsafe(up));
    assert.deepEqual(await shape(), first);
    await sql.begin(tx => tx.unsafe(down));
    assert.deepEqual(await tablesNow(), []);
    assert.deepEqual(await everything(), all.filter(name => !TABLES.includes(name)), 'the down file touches nothing else');
    await sql.begin(tx => tx.unsafe(up));
    assert.deepEqual(await shape(), first);
  });

  for (const [name, check] of STORE_CONTRACT) {
    test(`PG-2: ${name}`, async () => { await empty(); await check(createPostgresStore(sql)); });
  }

  test('PG-3: the tables themselves refuse what the watch never writes', async () => {
    await empty();
    const notice = ({ key = 'anomaly:L1:FILING_FAILED:1', kind = 'anomaly', subject = 's', body = 'b', status = 'pending', attempts = 0 } = {}) => sql`
      INSERT INTO public.classroom_notices (key, kind, subject, body, status, attempts) VALUES (${key}, ${kind}, ${subject}, ${body}, ${status}, ${attempts})`;
    await assert.rejects(notice({ key: 'Anomaly:L1' }), /check/i);
    await assert.rejects(notice({ key: 'anomaly:L1/../x' }), /check/i);
    await assert.rejects(notice({ key: `anomaly:${'x'.repeat(181)}` }), /check/i);
    await assert.rejects(notice({ kind: 'invite' }), /check/i);
    await assert.rejects(notice({ subject: 'x'.repeat(201) }), /check/i);
    await assert.rejects(notice({ body: '' }), /check/i);
    await assert.rejects(notice({ status: 'queued' }), /check/i);
    await assert.rejects(notice({ attempts: -1 }), /check/i);
    const mark = ({ id = 'F1', state = null, retries = 0 } = {}) => sql`INSERT INTO public.classroom_recording_watch (provider_file_id, copy_state, auto_retries) VALUES (${id}, ${state}, ${retries})`;
    await assert.rejects(mark({ state: 'gone' }), /check/i);
    await assert.rejects(mark({ retries: 11 }), /check/i);
    await assert.rejects(mark({ id: '' }), /check/i);
    await notice();
    await assert.rejects(notice(), /duplicate key/i);
    assert.deepEqual(await createPostgresStore(sql).counts(), { pending: 1, sending: 0, sent: 0, dead: 0 });
  });

  test('PG-4: a new connection may start with a list of keys (the watch\'s first question is one)', async () => {
    await empty();
    await createPostgresStore(sql).markChecked({ id: 'F1', state: 'present', now: T });
    // The connection the tests share is closed first, so this also runs on a server that takes one at a time.
    await sql.end({ timeout: 5 });
    try {
      const fresh = connect();
      const marks = await createPostgresStore(fresh).marks(['F1', 'site:drive']);
      assert.deepEqual([...marks.keys()], ['F1']);
      await fresh.end({ timeout: 5 });
      const other = connect();
      assert.deepEqual([...await createPostgresStore(other).existing(['summary:2026-12-04', 'drive:2026-12-04'])], []);
      await other.end({ timeout: 5 });
    } finally {
      sql = connect();
    }
  });

  withSeveral('PG-5: on separate connections at once: a notice is queued once, each notice is claimed by one sender, a retry is taken once', async () => {
    await empty();
    const stores = [connect(), connect(), connect()].map(client => createPostgresStore(client));
    const one = { key: 'anomaly:L1:FILING_FAILED:1', kind: 'anomaly', lessonId: 'L1', subject: 's', body: 'b' };
    for (let round = 0; round < 5; round += 1) {
      await empty();
      const added = await Promise.all(stores.map(store => store.enqueue([one], T)));
      assert.equal(added.reduce((sum, count) => sum + count, 0), 1);
    }
    await empty();
    const keys = Array.from({ length: 12 }, (_, index) => `anomaly:L${index}:FILING_FAILED:1`);
    await stores[0].enqueue(keys.map(key => ({ ...one, key })), T);
    const drain = async (store, workerId) => { const got = []; for (let claim = await store.claim({ workerId, now: T, leaseMs: MINUTE_MS }); claim; claim = await store.claim({ workerId, now: T, leaseMs: MINUTE_MS })) got.push(claim.notice.key); return got; };
    const claimed = await Promise.all(stores.map((store, index) => drain(store, `w${index}`)));
    assert.deepEqual(claimed.flat().sort(), [...keys].sort(), 'every notice once, none twice');
    for (const id of ['F-new', 'F-seen']) {
      if (id === 'F-seen') await stores[0].markChecked({ id, state: 'present', now: T - HOUR_MS });
      const first = await Promise.all(stores.map(store => store.takeAutoRetry({ id, expected: 0, now: T, minGapMs: 6 * HOUR_MS })));
      assert.equal(first.filter(Boolean).length, 1, `${id}: the first retry is taken once`);
      const second = await Promise.all(stores.map(store => store.takeAutoRetry({ id, expected: 1, now: T + 6 * HOUR_MS, minGapMs: 6 * HOUR_MS })));
      assert.equal(second.filter(Boolean).length, 1, `${id}: the second retry is taken once`);
    }
  });

  withSeveral('PG-6: three whole watches at once on three connections: one e-mail per notice, one requeue', async () => {
    await empty();
    const start = Date.UTC(2026, 11, 3, 14, 0);
    const classroom = classroomOf({
      lessons: [lessonAt('L1', 'Room2', start)],
      rows: [fileRow('F1', 'L1', 'FAILED', { job: { status: 'dead', attempts: 5, error: 'TRANSIENT: busy', blockedReason: null } })],
      anomalies: [anomaly('L1', 'FILING_FAILED', start + 3 * HOUR_MS)],
    });
    const mail = mailService();
    // 2026-12-04 09:05 in Taipei: the first notice and the day's summary are both due.
    const now = Date.UTC(2026, 11, 4, 1, 5);
    const results = await Promise.all([connect(), connect(), connect()].map((client, index) => runRecordingWatch({
      classroom, outbox: createPostgresStore(client), roomName: async lesson => lesson.room, now, env: ENV, fetchImpl: mail.fetchImpl, workerId: `w${index}`,
    })));
    assert.equal(results.reduce((sum, result) => sum + result.autoRetried, 0), 1);
    assert.equal(classroom.requeues.length, 1);
    assert.equal(results.reduce((sum, result) => sum + result.queued, 0), 2);
    assert.equal(results.reduce((sum, result) => sum + result.sent, 0), 2);
    assert.deepEqual(mail.deliveries.map(email => email.key).sort(), [idempotencyKeyOf(`anomaly:L1:FILING_FAILED:${start + 3 * HOUR_MS}`), idempotencyKeyOf('summary:2026-12-04')].sort());
    assert.deepEqual(await createPostgresStore(sql).counts(), { pending: 0, sending: 0, sent: 2, dead: 0 });
    // Once more, later the same day: nothing new.
    const again = await runRecordingWatch({ classroom, outbox: createPostgresStore(sql), roomName: async lesson => lesson.room, now: now + 10 * MINUTE_MS, env: ENV, fetchImpl: mail.fetchImpl, workerId: 'w9' });
    assert.deepEqual([again.queued, again.sent, again.autoRetried], [0, 0, 0]);
    assert.equal(mail.deliveries.length, 2);
  });
}
