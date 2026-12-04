import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

// The backup policy for classroom data (H8, 2026-11-07): one switch, data/backup-policy.json, read
// by the weekly backup, the monthly restore drill and the manual encrypted backup
// (restorable-backup/snapshot.ps1, from main). With excludeClassroomData true (H8 option 2) those
// three backups keep the nine classroom tables' structure, constraints, indexes and row level
// security but none of their rows: classroom data is then NOT protected by any of them, and the
// daily backup leaves it out too unless BACKUP_INCLUDE_CLASSROOM=1. It stays false until iHear
// approves option 2, and is changed only by a reviewed commit.
//
// The room channel (db/room-channel/031: the fixed rooms' whiteboard, chat and share turn) is left
// out of the weekly backup and the monthly drill whatever the switch says (2026-12-05). Its rows
// live only for hours (lib/room-channel/retention.mjs, removed by the scheduled purge), 031 says
// they must stay out of the backups, and a backup keeps them far longer (the weekly one 90 days).
// Its four tables keep their structure, constraints, indexes and row level security. The daily
// backup never reads them: it reads only the tables scripts/classroom-backup-tables.mjs names, and
// only with BACKUP_INCLUDE_CLASSROOM=1. The manual encrypted backup reads only the switch and
// builds its own option, so it still keeps these rows until it is changed as well.
//   node scripts/backup-policy.mjs                    the policy, as JSON
//   node scripts/backup-policy.mjs --pg-dump-option   the one pg_dump option it adds
//   ... --file <path>                                 another policy file (tests only)
export const BACKUP_POLICY_FILE = "data/backup-policy.json";
export const CLASSROOM_EXCLUSION_OPTION = "--exclude-table-data=public.classroom_*";
// Exactly the room channel's tables: every table 031 creates is named classroom_room_…, and no
// other table is (tests/operations-config.test.mjs checks both).
export const ROOM_CHANNEL_EXCLUSION_OPTION = "--exclude-table-data=public.classroom_room_*";

export function parseBackupPolicy(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`${BACKUP_POLICY_FILE} is not valid JSON`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).join() !== "excludeClassroomData" || typeof value.excludeClassroomData !== "boolean") {
    throw new Error(`${BACKUP_POLICY_FILE} must be exactly { "excludeClassroomData": true } or { "excludeClassroomData": false }`);
  }
  return value;
}

export function readBackupPolicy(file = path.join(process.cwd(), BACKUP_POLICY_FILE)) {
  return parseBackupPolicy(readFileSync(file, "utf8"));
}

// One option either way, which the workflows pass as one quoted word: the classroom pattern covers
// the room channel's tables too.
export const pgDumpOptionFor = (policy) => (policy.excludeClassroomData ? CLASSROOM_EXCLUSION_OPTION : ROOM_CHANNEL_EXCLUSION_OPTION);

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--file");
  try {
    const policy = readBackupPolicy(at >= 0 ? path.resolve(args[at + 1]) : undefined);
    if (args.includes("--pg-dump-option")) process.stdout.write(pgDumpOptionFor(policy));
    else console.log(JSON.stringify({ ...policy, classroomRows: policy.excludeClassroomData ? "left out of the weekly, monthly and manual backups, which then do not protect them" : "included in the weekly, monthly and manual backups", roomChannelRows: "left out of the weekly backup and the monthly drill (031)" }));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
