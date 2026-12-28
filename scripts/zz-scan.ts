/** THROWAWAY (never committed): every `fy ...` command written in what is taught, through the real verb table of fy. */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { registry } from '../packages/cli/src/generated/commands.ts';
import { buildVerbTable, resolveVerb, type VerbEntry } from '../packages/cli/src/lib/verbs.ts';

const table = buildVerbTable(registry);
const files = spawnSync('git', ['ls-files'], { encoding: 'utf8', maxBuffer: 1 << 28 }).stdout.split('\n').filter(Boolean);
const TEXT = /\.(md|ts|tsx|yaml|yml|sh|txt|json|tsv)$/u;
const SKIP = /(^|\/)(node_modules|generated|tests?|testing|fixtures)\/|\.test\.|\.visual\.|(^|\/)(bun\.lock|package\.json|route-security\.json|surface\.tsv|surface-removed\.tsv|built-ins\.json|CHANGELOG\.md)$|^docs\/(handover|design)|^handover\.md$|^config\/surface/u;
const flagsOf = (entry: VerbEntry): Set<string> => {
  const own = new Set<string>(['--help', '-h', '--json', '--version', '--daemon', '--host', '--session', '--yes', '--quiet', '--no-color']);
  const take = (e: VerbEntry): void => {
    for (const o of e.options ?? []) for (const m of o.flag.matchAll(/(?:^|[ ,])(-{1,2}[A-Za-z][A-Za-z0-9-]*)/gu)) own.add(m[1] as string);
  };
  take(entry);
  if (entry.alias !== undefined) {
    const target = table.entries.find(e => e.line === entry.alias || e.words.join(' ') === (entry.alias ?? '').split(/\s+/u).filter(w => /^[a-z][a-z0-9-]*$/u.test(w)).join(' '));
    if (target !== undefined) take(target);
  }
  return own;
};
const OCC = /(?:^|[`'"(]|\$ |: |\| )fy ((?:[a-z][a-z0-9-]*)(?: [^`'")\n]*)?)/gu;
const out: string[] = [];
let seen = 0;
for (const file of files) {
  if (!TEXT.test(file) || SKIP.test(file)) continue;
  let text: string;
  try { text = readFileSync(file, 'utf8'); } catch { continue; }
  const lines = text.split('\n');
  lines.forEach((line, at) => {
    for (const m of line.matchAll(OCC)) {
      const rest = (m[1] as string).trim();
      const tokens = rest.split(/\s+/u).filter(Boolean);
      const lead: string[] = [];
      for (const t of tokens) { if (/^[a-z][a-z0-9-]*$/u.test(t)) lead.push(t); else break; }
      if (lead.length === 0) continue;
      const flags = tokens.filter(t => /^--?[A-Za-z][A-Za-z0-9-]*(=.*)?$/u.test(t)).map(t => t.split('=')[0] as string);
      seen += 1;
      const res = resolveVerb(table, [...lead, ...flags]);
      const where = `${file}:${at + 1}`;
      const shown = `fy ${tokens.slice(0, 8).join(' ')}`.slice(0, 120);
      const isGroup = table.entries.some(e => lead.every((w, i) => e.words[i] === w));
      if (res.kind === 'unknown') {
        if (!isGroup && !['help', 'version'].includes(lead[0] as string)) out.push(`${where}\tUNKNOWN VERB\t${shown}`);
      }
      else if (res.kind === 'subverb') {
        if (res.word !== undefined) out.push(`${where}\tUNKNOWN SUBVERB (${res.word})\t${shown}`);
      } else {
        const entry = res.entry;
        if (entry.hidden === true && entry.quiet !== true) out.push(`${where}\tOLD SPELLING STILL ANSWERS (${entry.words.join(' ')} -> ${entry.alias ?? '?'})\t${shown}`);
        const known = flagsOf(entry);
        for (const f of flags) if (!known.has(f) && !known.has(f.replace(/^--no-/u, '--'))) out.push(`${where}\tUNKNOWN FLAG ${f} of "${entry.words.join(' ')}"\t${shown}`);
      }
    }
  });
}
console.log(`SCANNED|${seen} command mentions in ${files.length} files`);
for (const line of out) console.log(`FOUND|${line}`);
