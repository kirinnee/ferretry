import { canBeLonger, type Grant, take, type ToolCall } from './grants.ts';
import type { ActKind, ActVerdict } from './kinds.ts';
import { decide, ROW_NAMES, type RowSettings } from './rows.ts';

/** What a check says about one command of a tool with a login. */
export type Outcome =
  /** It runs. `grants` is the list after a use was taken (absent when nothing was taken); `by` says why. */
  | { readonly run: true; readonly by: 'row' | 'yes'; readonly grants?: readonly Grant[] }
  /** It does not run, and the sentence says why. */
  | { readonly refuse: string }
  /** A person is asked. `longer` says whether "Allow for longer" is offered. */
  | {
      readonly ask: {
        readonly kind: ActKind;
        readonly kinds: readonly ActKind[];
        readonly words: string;
        readonly target: string | undefined;
        readonly longer: boolean;
      };
    };

type Acting = Exclude<ActVerdict, { refused: string }>;

/**
 * Where a kubectl command acts, as one string a lasting yes can hold: the cluster's ADDRESS (not the name in the login file), and the
 * namespace it names or the context's own, or `(cluster-wide)` for a thing that lives in no namespace. `undefined` when it is not
 * surely read: a file (it names its own namespaces inside), a kind that may be custom, nothing named. Then the question is for once only.
 */
export function kubectlTarget(
  clusterAddress: string,
  defaultNamespace: string | undefined,
  verdict: Acting,
): string | undefined {
  if (verdict.files.length > 0 || verdict.scope === 'unsure') return undefined;
  if (verdict.scope === 'cluster') return `${clusterAddress}/(cluster-wide)`;
  return `${clusterAddress}/${verdict.namespace ?? defaultNamespace ?? 'default'}`;
}

/** Whether a yes may last for this command: every kind may, it starts no program inside, and where it acts was read. */
export const mayLast = (verdict: Acting, target: string | undefined): boolean =>
  target !== undefined && !verdict.programs && verdict.kinds.every(canBeLonger);

/**
 * Settles one command: the table's word, the person's rows, and the yes that still lasts. A command is every kind it is, and a row that is
 * Off for any of them says no. `target` is `undefined` when Ferretry could not read where the command acts: then no yes that lasts is used or
 * offered, and the question is for once only.
 */
export function outcomeOf(
  verdict: ActVerdict,
  settings: RowSettings | undefined,
  who: Omit<ToolCall, 'kind' | 'target'>,
  target: string | undefined,
  grants: readonly Grant[],
  now: number,
): Outcome {
  if ('refused' in verdict) return { refuse: verdict.refused };
  const { kind, kinds, words } = verdict;
  const off = kinds.filter(each => decide(each, settings) === 'off');
  if (off.length > 0)
    return { refuse: `${off.map(each => ROW_NAMES[each]).join(' and ')}: the person turned this off for this tool` };
  if (kinds.every(each => decide(each, settings) === 'run')) return { run: true, by: 'row' };
  const longer = mayLast(verdict, target);
  if (longer && target !== undefined) {
    const used = take(grants, { ...who, kind, target }, now);
    if (used.taken !== undefined) return { run: true, by: 'yes', grants: used.grants };
  }
  return { ask: { kind, kinds, words, target, longer } };
}
