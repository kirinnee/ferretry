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
  /** Where the command runs: a file it names is read from here. */
  readonly cwd?: string;
}

/**
 * One file a command names (`-f`, `-k`), as it is now. `bound`: its whole text was read, it is shown whole, and a yes counts for exactly
 * this text (it is read again at the next run, so another text is another question). Not bound (a folder, `-k`, an address, `-`, a file too
 * large or unreadable): its content is not shown, and the yes is for once only.
 */
export interface FileFact {
  readonly name: string;
  readonly bound: boolean;
  /** Not shown because it holds a Secret (its yes is bound to its real text all the same). */
  readonly secret?: boolean;
  readonly text?: string;
  readonly size?: number;
}

/** What a question is about: the command whole, what it does, where, and whether a yes that lasts is offered. */
export interface ToolQuestion {
  readonly run: CheckedRun;
  readonly kind: ActKind;
  readonly kinds: readonly ActKind[];
  readonly words: string;
  readonly target: string | undefined;
  /** The cluster's address as it was read, also where the namespaces stand in a file (then `target` is undefined). */
  readonly cluster: string | undefined;
  readonly files: readonly FileFact[];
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
  /** Whether this install is still on the project: one that was taken off while a question stood is no install to run with. */
  readonly present: (run: CheckedRun) => boolean;
  /** A fingerprint of the install's login: a yes that lasts is bound to it, so a sign-in again or a swapped login asks anew. */
  readonly login?: (run: CheckedRun) => string | undefined;
  /** Where kubectl acts, read with the install's OWN login, never by the ferret: the cluster's address and the context's namespace. */
  readonly kubectlWhere: (
    run: CheckedRun,
  ) => Promise<{ readonly cluster: string; readonly namespace?: string } | undefined>;
  readonly grants: {
    readonly take: (call: ToolCall) => Promise<Grant | undefined>;
    readonly add: (grant: Grant) => Promise<boolean>;
  };
  /** What the files the command names hold, read now: a file the person can be shown whole and a yes can be bound to, or one they cannot. */
  readonly files: (run: CheckedRun, names: readonly string[]) => Promise<readonly FileFact[]>;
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
    const login = this.ports.login?.(run);
    const call = (kind: ActKind, at: string): ToolCall => ({
      ...who,
      kind,
      target: at,
      ...(login === undefined ? {} : { login }),
    });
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
    if (settled.ask.longer && target !== undefined && verdict.files.length === 0) {
      const used = await this.ports.grants.take(call(kind, target));
      if (used !== undefined) return undefined;
    }
    const files = await this.ports
      .files(run, verdict.files)
      .catch(() => verdict.files.map(name => ({ name, bound: false })));
    const answer = await this.ports.ask({
      run,
      kind,
      kinds: settled.ask.kinds,
      words: settled.ask.words,
      target,
      cluster: where?.cluster,
      files,
      // A long yes is for a command, and a file is another content each time: where files stand, the yes is once, bound to this very content.
      longer: settled.ask.longer && verdict.files.length === 0,
    });
    if ('no' in answer) return answer.no;
    // The install taken off while the question stood: its login is gone with it, and a run goes on with nothing of a snapshot.
    if (!this.ports.present(run)) return 'this install was taken off while you were asked. Nothing was run.';
    // What was asked about is read once more: the file the ferret wrote into meanwhile, or the login that now points elsewhere, is another
    // question (this yes is spent).
    const [nowWhere, nowFiles] = await Promise.all([
      this.ports.kubectlWhere(run).catch(() => undefined),
      this.ports.files(run, verdict.files).catch(() => verdict.files.map(name => ({ name, bound: false }))),
    ]);
    if (nowWhere?.cluster !== where?.cluster || nowWhere?.namespace !== where?.namespace || !sameFiles(files, nowFiles))
      return 'It changed while you were asked (the file or where it acts), so the yes does not count. Nothing was run. Run it again: it asks anew.';
    // The question can stand for minutes: the rows are looked at AGAIN after the answer, and a newer word of the person (Off, or the install taken
    // off) is what counts. The first no, to the yes that was just given.
    const again = outcomeOf(verdict, this.ports.settings(run), who, target, [], this.ports.nowMs());
    if ('refuse' in again) return again.refuse;
    if (answer.yes === 'once' || target === undefined || !settled.ask.longer || verdict.files.length > 0)
      return undefined;
    const grant = grantOf(this.ports.newId(), call(kind, target), answer.scope, answer.longer, this.ports.nowMs());
    // A yes that cannot be written down, or is out of its limits, is a yes for this one run.
    if (grant !== undefined && (await this.ports.grants.add(grant))) await this.ports.grants.take(call(kind, target));
    return undefined;
  }
}

const sameFiles = (one: readonly FileFact[], other: readonly FileFact[]): boolean =>
  one.length === other.length &&
  one.every((file, at) => {
    const next = other[at];
    // A file that is not read cannot be told apart: the same name is the same thing, the yes is for once, and the last instant is declared.
    return next !== undefined && file.name === next.name && file.bound === next.bound && file.text === next.text;
  });
