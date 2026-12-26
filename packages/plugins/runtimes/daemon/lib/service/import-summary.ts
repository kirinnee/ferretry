/**
 * The one sentence an import ends with, in words a person reads: which runtimes it made, named the way every screen names a
 * runtime (`runtimeWords`), never by the stored name (`claude-default`).
 */
import { type NamedRuntime, runtimeWords } from '../../../contract/index.ts';
import type { ImportPlan } from '../account/import.ts';
import type { AccountModel } from '../account/schema.ts';
import { harnessKey } from './foreign.ts';

/** A folder file an import left out, by the path it would have had, with why. */
export interface LeftOut {
  readonly path: string;
  readonly reason: string;
}

/** The most left-out files one sentence names; the rest are counted. */
const MAX_LEFT_OUT_NAMED = 20;

/** One folder's files into `assets` (under `prefix`); what the read skipped is handed back, so a partial import never reads as whole. */
export function takeFolder(
  folder: { readonly files: readonly { path: string; content: string }[]; readonly skipped: readonly LeftOut[] },
  prefix: string,
  assets: { path: string; content: string }[],
): LeftOut[] {
  for (const entry of folder.files) assets.push({ path: `${prefix}/${entry.path}`, content: entry.content });
  return folder.skipped.map(entry => ({ path: `${prefix}/${entry.path}`, reason: entry.reason }));
}

/** `Not imported: a (why), b (why), and N more.` as one sentence, or none when nothing was left out. */
export function notImported(left: readonly LeftOut[]): string[] {
  if (left.length === 0) return [];
  const named = left.slice(0, MAX_LEFT_OUT_NAMED).map(entry => `${entry.path} (${entry.reason})`);
  const more = left.length - named.length;
  return [`Not imported: ${named.join(', ')}${more > 0 ? `, and ${String(more)} more` : ''}.`];
}

/**
 * What a plan adds to the parts of a setup, said before it is applied. An ordinary import names each profile it makes or
 * extends, as it always has. `--only skills` names each skills selection with the skills it holds, then each profile by the
 * layers it GAINS, so the person sees exactly what every profile in use will receive.
 */
export function importedPartLines(plan: ImportPlan, existing: AccountModel | undefined, skillsOnly: boolean): string[] {
  if (!skillsOnly) return Object.keys(plan.profiles).map(name => `Profile ${name}.`);
  const skills = plan.components.flatMap(component =>
    component.kind === 'skills' ? [`Skills ${component.name}: ${component.value.items.join(', ')}.`] : [],
  );
  const profiles = Object.entries(plan.profiles).map(([name, profile]) => {
    const before = existing?.profiles[name]?.layers;
    return before === undefined
      ? `Profile ${name}.`
      : `Profile ${name} gains ${profile.layers.filter(layer => !before.includes(layer)).join(', ')}.`;
  });
  return [...skills, ...profiles];
}

/** `1 runtime created on QA Box: Claude.`, or what was imported when it made none; then what was left out. */
export function importSummary(
  machine: string,
  plan: ImportPlan,
  existing: AccountModel,
  left: readonly LeftOut[] = [],
): string {
  return [importedWords(machine, plan, existing), ...notImported(left)].join(' ');
}

function importedWords(machine: string, plan: ImportPlan, existing: AccountModel): string {
  const named = (name: string, runtime: { credential: string; namedByOwner?: unknown }): NamedRuntime[] => {
    const credential = plan.credentials[runtime.credential] ?? existing.credentials[runtime.credential];
    return credential === undefined
      ? []
      : [
          {
            name,
            harness: harnessKey(credential.harness),
            credential: { id: runtime.credential, store: credential.store, label: credential.label },
            ...(runtime.namedByOwner === undefined ? {} : { namedByOwner: true as const }),
          },
        ];
  };
  const sources = Object.entries(plan.runtimes).flatMap(([name, runtime]) => named(name, runtime));
  // The numbers come from the machine's every runtime, so the sentence says what the next page says.
  const others = Object.entries(existing.runtimes)
    .filter(([name]) => plan.runtimes[name] === undefined)
    .flatMap(([name, runtime]) => named(name, runtime));
  if (sources.length === 0) return `Imported into ${machine}.`;
  const called = runtimeWords(sources, undefined, [...sources, ...others]);
  const words = sources.map(source => called.get(source.name)?.name ?? source.name).toSorted();
  return `${String(sources.length)} ${sources.length === 1 ? 'runtime' : 'runtimes'} created on ${machine}: ${words.join(', ')}.`;
}
