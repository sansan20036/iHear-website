// 2026-12-05: the `run: |` script of one named step in a workflow file, as the runner gets it, so a
// test can run the very lines the workflow runs (on synthetic input, or on a real dump's list).
export function workflowStepRun(text, name) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex(line => line.trim() === `- name: ${name}`);
  if (start < 0) throw new Error(`no step named "${name}"`);
  if (lines.findIndex((line, i) => i > start && line.trim() === `- name: ${name}`) >= 0) throw new Error(`two steps named "${name}"`);
  const indent = lines[start].indexOf('-');
  const next = lines.findIndex((line, i) => i > start && line.trim() !== '' && line.search(/\S/) <= indent);
  const step = lines.slice(start + 1, next < 0 ? lines.length : next);
  const at = step.findIndex(line => /^\s*run: \|\s*$/.test(line));
  if (at < 0) throw new Error(`the step "${name}" has no run: | block`);
  const bodyIndent = step[at + 1]?.search(/\S/) ?? -1;
  if (bodyIndent <= step[at].search(/\S/)) throw new Error(`the step "${name}" has an empty run block`);
  const body = [];
  for (const line of step.slice(at + 1)) {
    if (line.trim() !== '' && line.search(/\S/) < bodyIndent) break;
    body.push(line.slice(bodyIndent));
  }
  return `${body.join('\n').trimEnd()}\n`;
}
