/**
 * Tasks (`board`), the agenda and topics are three plugins that work alone: none of them may name another of the three, or loops, in an
 * import or in its `package.json`, its tests too. What they say when several are on lives in the pair texts and in neutral hooks and
 * events; loops works on tasks, so loops may name the Board and never the other way round.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Check, type Finding, runMain } from '../gen/lib/check.ts';
import type { ImportEdge } from '../gen/lib/imports.ts';

const APART: ReadonlySet<string> = new Set(['board', 'agenda', 'topics'].map(id => `@ferretry/plugin-${id}`));
const UNNAMED: ReadonlySet<string> = new Set([...APART, '@ferretry/plugin-loops', '@ferretry/plugin-rounds']);
const WHY =
  'each works alone: use a neutral hook or an event of its own, and put a proof over both into the plugin that needs the other';

/** Whether package `from` must not name package `to`. */
const forbidden = (from: string, to: string): boolean => APART.has(from) && to !== from && UNNAMED.has(to);

/** Why an import is refused, or undefined when it is allowed; a path into the other plugin's folder counts like its name. */
export function refusal(edge: ImportEdge): string | undefined {
  const to = edge.toPkg?.name;
  return to !== undefined && forbidden(edge.fromPkg.name, to)
    ? `${edge.fromPkg.name} imports ${to}; ${WHY}`
    : undefined;
}

/** The packages a `package.json` names in any of its dependency lists that it must not. */
export function refusedNames(name: string, manifest: Readonly<Record<string, unknown>>): readonly string[] {
  const lists = Object.entries(manifest).filter(([key]) => /dependencies$/iu.test(key));
  const named = lists.flatMap(([, list]) => (typeof list === 'object' && list !== null ? Object.keys(list) : []));
  return [...new Set(named)].filter(to => forbidden(name, to));
}

export const check: Check = {
  name: 'plugins-apart',
  summary: 'tasks, the agenda and topics name neither each other nor loops',
  async run(ctx) {
    const model = await ctx.model();
    const findings: Finding[] = [];
    for (const edge of model.edges) {
      const why = refusal(edge);
      if (why !== undefined)
        findings.push({
          check: 'plugins-apart',
          where: `${edge.from.slice(model.ws.root.length + 1)}:${String(edge.line)}`,
          message: why,
        });
    }
    for (const pkg of model.ws.packages) {
      if (!APART.has(pkg.name)) continue;
      const file = join(pkg.dir, 'package.json');
      for (const to of refusedNames(pkg.name, JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>))
        findings.push({ check: 'plugins-apart', where: file, message: `${pkg.name} names ${to}; ${WHY}` });
    }
    return findings;
  },
};

if (import.meta.main) await runMain(check, process.argv.slice(2));
