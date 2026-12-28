import { kubectlTarget, outcomeOf } from '../../../contract/tool-acts/decision.ts';
import { grantOf, type Grant, type Longer, type ToolCall } from '../../../contract/tool-acts/grants.ts';
import type { ActKind, ActVerdict } from '../../../contract/tool-acts/kinds.ts';
import { kubectlVerdict } from '../../../contract/tool-acts/kubectl.ts';
import { isGuardedProgram, type RowSettings } from '../../../contract/tool-acts/rows.ts';

/** One command as the run settled it: whose, which install of which project, and the program with its arguments. */
export interface CheckedRun {
  readonly project: string;
  readonly tool: string;
  readonly install: string;
  readonly ferret: string;
  readonly program: string;
  readonly args: readonly string[];
}

/** What a question is about: the command whole, what it does, where, and whether a yes that lasts is offered. */
export interface ToolQuestion {
  readonly run: CheckedRun;
  readonly kind: ActKind;
  readonly kinds: readonly ActKind[];
  readonly words: string;
  readonly target: string | undefined;
  readonly files: readonly string[];
  readonly longer: boolean;
}

/** The person's answer: yes once, yes for longer (for whom and how long), or no with the sentence the ferret is told. */
export type ToolAnswer =
  | { readonly yes: 'once' }
  | { readonly yes: 'longer'; readonly scope: 'ferret' | 'project'; readonly longer: Longer }
  | { readonly no: string };

export interface ToolActsPorts {
  /** The rows a person chose for this install; `undefined` when it names none. */
  readonly settings: (run: CheckedRun) => RowSettings | undefined;
  /** Where kubectl acts, read with the install's OWN login, never by the ferret: the cluster's address and the context's namespace. */
  readonly kubectlWhere: (
    run: CheckedRun,
  ) => Promise<{ readonly cluster: string; readonly namespace?: string } | undefined>;
  readonly grants: {
    readonly take: (call: ToolCall) => Promise<Grant | undefined>;
    readonly add: (grant: Grant) => Promise<boolean>;
  };
  readonly ask: (question: ToolQuestion) => Promise<ToolAnswer>;
  readonly nowMs: () => number;
  readonly newId: () => string;
}

/** The table for a program, or `undefined` when none is written yet (the program then runs as it always did). */
function verdictFor(program: string, args: readonly string[]): ActVerdict | undefined {
  return program === 'kubectl' ? kubectlVerdict(args) : undefined;
}

/**
 * THE CHECK of a ferret's command of a tool with a login: the table says what it does, the person's rows and a yes that lasts say whether
 * it goes, and a person is asked when neither does. Returns the sentence that refuses, or `undefined` when it may run.
 */
export class ToolActsCheck {
  constructor(private readonly ports: ToolActsPorts) {}

  async check(run: CheckedRun): Promise<string | undefined> {
    if (!isGuardedProgram(run.program)) return undefined;
    const verdict = verdictFor(run.program, run.args);
    if (verdict === undefined) return undefined;
    if ('refused' in verdict) return verdict.refused;
    const who = { project: run.project, tool: run.tool, install: run.install, ferret: run.ferret };
    const settings = this.ports.settings(run);
    const first = outcomeOf(verdict, settings, who, undefined, [], this.ports.nowMs());
    if ('refuse' in first) return first.refuse;
    if ('run' in first) return undefined;

    // Where it acts is read NOW, at the start, with the install's own login; unread = once only.
    const where = await this.ports.kubectlWhere(run).catch(() => undefined);
    const target = where === undefined ? undefined : kubectlTarget(where.cluster, where.namespace, verdict);
    const settled = outcomeOf(verdict, settings, who, target, [], this.ports.nowMs());
    if ('refuse' in settled) return settled.refuse;
    if ('run' in settled) return undefined;
    const { kind } = settled.ask;
    if (settled.ask.longer && target !== undefined) {
      const used = await this.ports.grants.take({ ...who, kind, target });
      if (used !== undefined) return undefined;
    }
    const answer = await this.ports.ask({
      run,
      kind,
      kinds: settled.ask.kinds,
      words: settled.ask.words,
      target,
      files: verdict.files,
      longer: settled.ask.longer,
    });
    if ('no' in answer) return answer.no;
    if (answer.yes === 'once' || target === undefined || !settled.ask.longer) return undefined;
    const grant = grantOf(
      this.ports.newId(),
      { ...who, kind, target },
      answer.scope,
      answer.longer,
      this.ports.nowMs(),
    );
    // A yes that cannot be written down, or is out of its limits, is a yes for this one run.
    if (grant !== undefined && (await this.ports.grants.add(grant)))
      await this.ports.grants.take({ ...who, kind, target });
    return undefined;
  }
}
