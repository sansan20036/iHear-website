// Recording watch (2026-12-04): the site's own pass, wired to the classroom's store, Drive and the
// owners' words. Called by the scheduled tick only (app/api/classroom/scheduled-tick), after its usual
// work, when CLASSROOM_RECORDING_WATCH is "on". The outbox lives in the same database as the
// classroom (tables of db/recording-watch/032_classroom_recording_watch.sql), through a client of its
// own with one connection; without a database (local runs) it is kept in memory.
import postgres from "postgres";

import { filingStateOf } from "../classroom-blocks";
import type { ClassroomDrive } from "../classroom-drive";
import { driveGrantView, siteDriveGrantMode } from "../classroom-drive-grant";
import { fixedRoomOf } from "../classroom-fixed-room-facts";
import type { ClassroomEvent, ClassroomLesson, ClassroomStore, RecordingFile } from "../classroom-store";
import { createMemoryStore } from "./store-memory.mjs";
import { createPostgresStore } from "./store-postgres.mjs";
import { recordingWatchOn } from "./switches.mjs";
import { runRecordingWatch } from "./watch.mjs";

type Outbox = ReturnType<typeof createMemoryStore> | ReturnType<typeof createPostgresStore>;
const globalForWatch = globalThis as unknown as { ihearRecordingWatch?: Outbox; ihearRecordingWatchSql?: postgres.Sql };

export function recordingWatchOutbox(): Outbox {
  if (globalForWatch.ihearRecordingWatch) return globalForWatch.ihearRecordingWatch;
  const databaseUrl = process.env.IHEAR_FORCE_FILE_STORE === "1" ? "" : process.env.POSTGRES_URL || process.env.DATABASE_URL || "";
  if (databaseUrl) {
    globalForWatch.ihearRecordingWatchSql ??= postgres(databaseUrl, {
      max: 1,
      prepare: false,
      ssl: process.env.POSTGRES_SSL === "disable" ? false : "require",
      onnotice: () => undefined,
      idle_timeout: 10,
    });
    globalForWatch.ihearRecordingWatch = createPostgresStore(globalForWatch.ihearRecordingWatchSql);
  } else {
    globalForWatch.ihearRecordingWatch = createMemoryStore();
  }
  return globalForWatch.ihearRecordingWatch;
}

// A lesson's room as the owners know it: a block room's label, a fixed room's name, else its code.
async function roomNameOf(store: ClassroomStore, lesson: ClassroomLesson) {
  if (lesson.roomLabel) return lesson.roomLabel;
  const roomId = fixedRoomOf(await store.eventsFor([lesson.id]));
  if (roomId) {
    const room = await import("../classroom-fixed-rooms").then((fixed) => fixed.readRoom(store, roomId)).catch(() => null);
    if (room?.label) return room.label;
  }
  return lesson.code;
}

export async function runSiteRecordingWatch({ store, drive, deadline, workerId }: { store: ClassroomStore; drive: ClassroomDrive | null; deadline: number; workerId: string }) {
  if (!recordingWatchOn()) return { on: false };
  return runRecordingWatch({
    classroom: store,
    outbox: recordingWatchOutbox(),
    drive: drive && drive.kind !== "none" ? drive : null,
    driveView: siteDriveGrantMode() ? () => driveGrantView(store, { check: true }) : null,
    roomName: (lesson: ClassroomLesson) => roomNameOf(store, lesson),
    isDeleted: (row: { record: RecordingFile; retention: ClassroomEvent[] }) => filingStateOf(row.record, row.retention).status === "DELETED",
    now: Date.now(),
    clock: () => Date.now(),
    deadline,
    workerId,
  });
}
