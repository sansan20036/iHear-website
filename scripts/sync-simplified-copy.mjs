// 2026-12-03: the admin's Simplified Chinese words, made from its Traditional Chinese words (the
// source), so the two never drift apart and nobody keeps a third copy by hand. A file opts in with two
// blocks: the Traditional one between `// <zhHant>` and `// </zhHant>` (an object `const zhHant = {…}`),
// and the line `// <zhHans> …` followed by `// </zhHans>`, between which this script writes the
// Simplified one (OpenCC, Taiwan phrases → Mainland). Only Chinese characters change; the code around
// them is copied as it is.
//
//   node scripts/sync-simplified-copy.mjs          writes every file's Simplified block
//   node scripts/sync-simplified-copy.mjs --check  only says which files are out of date (exit 1)
//
// tests/classroom-rooms-copy.test.mjs runs the same check.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import OpenCC from "opencc-js";

export const COPY_FILES = [
  "app/admin/classrooms/rooms/rooms-copy.ts",
  "app/admin/classrooms/rooms/drive-words.ts",
];

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const toSimplified = OpenCC.Converter({ from: "twp", to: "cn" });

const TRADITIONAL = /\/\/ <zhHant>\r?\n([\s\S]*?)\/\/ <\/zhHant>/;
const SIMPLIFIED = /(\/\/ <zhHans>[^\n]*\n)([\s\S]*?)(\/\/ <\/zhHans>)/;

// The file as it should be: its Simplified block made again from its Traditional block.
export function withSimplified(source, name = "file") {
  const traditional = TRADITIONAL.exec(source);
  if (!traditional) throw new Error(`${name}: no // <zhHant> … // </zhHant> block`);
  if (!SIMPLIFIED.test(source)) throw new Error(`${name}: no // <zhHans> … // </zhHans> block`);
  const block = toSimplified(traditional[1]).replace(/^const zhHant = \{/m, "const zhHans: typeof zhHant = {");
  if (!block.includes("const zhHans: typeof zhHant = {")) throw new Error(`${name}: the Traditional block must start with \`const zhHant = {\``);
  return source.replace(SIMPLIFIED, (_, open, _old, close) => `${open}${block}${close}`);
}

// The files whose Simplified block is not what the Traditional one makes now.
export function outOfDate() {
  return COPY_FILES.filter((file) => {
    const source = readFileSync(path.join(root, file), "utf8");
    return withSimplified(source, file) !== source;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (process.argv.includes("--check")) {
    const stale = outOfDate();
    if (stale.length) {
      console.error(`Simplified Chinese is out of date in: ${stale.join(", ")}. Run: node scripts/sync-simplified-copy.mjs`);
      process.exit(1);
    }
    console.log("Simplified Chinese is up to date.");
  } else {
    for (const file of COPY_FILES) {
      const full = path.join(root, file);
      const source = readFileSync(full, "utf8");
      const next = withSimplified(source, file);
      if (next !== source) { writeFileSync(full, next); console.log(`updated ${file}`); } else console.log(`unchanged ${file}`);
    }
  }
}
