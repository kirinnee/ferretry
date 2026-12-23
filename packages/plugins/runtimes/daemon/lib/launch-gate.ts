/**
 * What a runtime's login does to a Claude launch, answered to Ferrets through the hooks it offers: its compaction
 * trigger, and for a key of another company the names of that company's models (`launch-model.ts`), as plain launch
 * variables. A project's `.claude` env still wins over both, as it did in v4 before 4.291.9 (owner ruling, !A500): nothing
 * here reads a folder's settings or refuses a start over one (docs/secrets.md).
 *
 * ONE checked snapshot per launch. A start, a restart, a revive, a move and an adoption all launch through Ferrets' one
 * `launchAttempt`, which is preceded by `start.decide`:
 *
 * - `start.decide` ({@link LaunchGate.decide}) judges a START's own compaction trigger against the model's window, reads
 *   the published facts ONCE (one publication read) and KEEPS the snapshot it read, keyed by the ferret.
 * - `launch.parts` ({@link LaunchGate.parts}) takes that snapshot and contributes from it: the login's compaction
 *   trigger as a `compact` part and its model names as an `env` part. It reads NOTHING again.
 *
 * FAIL CLOSED. Facts that cannot be read refuse the start of a Claude ferret that names a runtime. The parts source is
 * REQUIRED (`LaunchPartSource.required`): if it has no checked snapshot for a launch it throws a
 * {@link LaunchPartsRefusal}, and Ferrets refuses the launch with nothing started instead of skipping the source. A
 * runtime that is not published and a harness or ferret that names no runtime contribute nothing, deliberately.
 *
 * ONE exception: a login that sends Claude Code to another company, whose runtime is not published. Told no model, Claude Code
 * would ask that company for a Claude one, so the start is refused and a publish is asked for, which the next try finds done.
 * Nothing is awaited: a resume holds its ferret's lane, and a publish may be waiting for that very lane. A published runtime never
 * gets here, and any other login that is not published starts as it always did.
 */
import {
  checkCompactAt,
  type LaunchPart,
  type LaunchPartSource,
  LaunchPartsRefusal,
  type StartDecideInput,
} from '@ferretry/core-ferrets/contract';
import type { HookDecision } from '@ferretry/kernel/contract';
import { type HarnessKind, kindOrUndefined } from './harness-kind.ts';
import { CLAUDE_MODEL, resumedModel } from './launch-model.ts';
import { FleetManifestUnreadableError } from './manifest-reading.ts';
import { launchCompactAt, launchContextWindow, type ModelWindows } from './launch-compact-at.ts';

/** What the launch gate needs of one published runtime. */
interface RuntimeLaunchFacts {
  readonly kind: HarnessKind;
  /** Where ferrets on this account compact, in tokens, when the manifest names a number (`auto` is absent). */
  readonly compactAt?: number;
  /** Why an AUTO launch of it alone is refused (the account's `autoRefusal`); absent when none is. */
  readonly autoRefusal?: string;
  /** The account's default model and the context window its catalog declares per model: what caps a trigger. */
  readonly windows: ModelWindows;
  /** The model variables a key login of another company needs (`launchModelEnvironment`); absent for every other login. */
  readonly modelEnv?: Readonly<Record<string, string>>;
  /** What a new Claude ferret starts on when nobody names a model (`launchStartModel`). */
  readonly startModel?: string;
  /** The name of {@link startModel} when this login cannot use it: a start that names no other is refused. */
  readonly startModelGone?: string;
}

export interface RuntimeLaunchFactsSource {
  /**
   * The facts of the published runtime NAMED `runtime` (or with that id), all read inside one publication read; nothing
   * when none is published. Rejects when anything it needs is unreadable.
   */
  facts(runtime: string): Promise<RuntimeLaunchFacts | undefined>;
}

/**
 * The same facts for a ferret whose record still holds a runtime's FORMER name (a rename that was cut off before it reached the
 * record): `current` says what that runtime is called now. Asked only when nothing is published under the name given.
 */
export const factsByFormerName = (
  source: RuntimeLaunchFactsSource,
  current: (runtime: string) => Promise<string | undefined>,
): RuntimeLaunchFactsSource => ({
  facts: async runtime => {
    const found = await source.facts(runtime);
    if (found !== undefined) return found;
    const now = await current(runtime);
    return now === undefined || now === runtime ? undefined : await source.facts(now);
  },
});

const CLAUDE_CODE = 'claude-code';

/** No window is declared anywhere: an unstated window is UNKNOWN, and only the compact-at floor is checked. */
const NO_WINDOWS: ModelWindows = { models: [] };

/** What a `start.decide` checked and `launch.parts` is to use: the runtime asked for and the facts it read. */
interface CheckedLaunch {
  readonly runtime: string;
  readonly facts: RuntimeLaunchFacts | undefined;
}

export class LaunchGate {
  readonly #checked = new Map<string, CheckedLaunch>();

  constructor(
    private readonly deps: {
      readonly source: RuntimeLaunchFactsSource;
      /**
       * The organisation type of the login a launch spends (its own non-secret account file), by login id. Absent, or an
       * answer that rejects or is undefined: the launch carries no `account` part and the channel stays off.
       */
      readonly organizationType?: (login: string) => Promise<string | undefined>;
      /** The model a ferret last ran on, as its harness reported it: what a resumed conversation stays on. Absent or failing: not known. */
      readonly lastModel?: (ferret: StartDecideInput['ferret']) => Promise<string | undefined>;
      /** What a launch does about a runtime nothing is published for. Absent: it starts with no facts. */
      readonly unpublished?: {
        /** Whether this login sends Claude Code to another company, so that it must be told which model to ask for. */
        needsItsModels(login: string, kind: HarnessKind): Promise<boolean>;
        /** Asks for a publish and does not wait for it. */
        publishSoon(): void;
      };
    },
  ) {}

  /** The `start.decide` answer: a start whose own compaction trigger its model cannot honour is refused. */
  readonly decide = async (input: StartDecideInput): Promise<HookDecision> => {
    // A decision supersedes whatever an earlier one left for this ferret: nothing checked is ever reused across launches.
    this.#checked.delete(input.ferret);
    // A START's own compaction trigger is judged against the window of the model it names, for EVERY harness (v4's
    // `checkCompactAt` on the plan's window, before anything was written). A relaunch carries none here (the later launch
    // falls back to Auto). A runtime that is not named, or not published, has no declared window: an EXPLICIT value is then
    // judged against the floor only: a model that states no window has an UNKNOWN one (a `[1m]` selector still states 1M).
    const explicitCompactAt = input.by === 'resume' ? undefined : input.compactAt;
    if (input.runtime === undefined) {
      const refusal =
        explicitCompactAt === undefined
          ? undefined
          : checkCompactAt(explicitCompactAt, launchContextWindow(input.harness, input.model, NO_WINDOWS));
      return refusal === undefined ? { allow: true } : { allow: false, reason: refusal };
    }
    if (input.harness !== CLAUDE_CODE && explicitCompactAt === undefined) return { allow: true };
    let facts: RuntimeLaunchFacts | undefined;
    try {
      facts = await this.deps.source.facts(input.runtime);
    } catch (error) {
      // A manifest the daemon is rebuilding is a moment's refusal, not a broken start: say so, so the person tries again.
      if (error instanceof FleetManifestUnreadableError)
        return {
          allow: false,
          reason: `runtime ${input.runtime} was not started: ${error.message}`,
        };
      return {
        allow: false,
        reason: `the published runtimes could not be read, so runtime ${input.runtime} was not started: its compaction trigger cannot be checked against its model`,
      };
    }
    if (explicitCompactAt !== undefined) {
      const refusal = checkCompactAt(
        explicitCompactAt,
        launchContextWindow(input.harness, input.model, facts?.windows ?? NO_WINDOWS),
      );
      if (refusal !== undefined) return { allow: false, reason: refusal };
    }
    if (input.harness !== CLAUDE_CODE) return { allow: true };
    // A row of ANOTHER tool holds no name for this one (its login ran Codex until Claude Code came): the same as no row.
    if (facts?.kind !== kindOrUndefined(input.harness) && (await this.#wouldGuess(input.login))) {
      this.deps.unpublished?.publishSoon();
      return {
        allow: false,
        reason: `runtime ${input.runtime} was not started: its models are not ready yet, and without them it would ask for one your key may not have; try again in a moment`,
      };
    }
    if (input.by !== 'resume' && input.model === undefined && facts?.startModelGone !== undefined)
      return {
        allow: false,
        reason: `runtime ${input.runtime} was not started: its model ${facts.startModelGone} is not available on this login; pick another model for this ferret, or change the runtime’s default`,
      };
    this.#checked.set(input.ferret, { runtime: input.runtime, facts });
    return { allow: true };
  };

  /** Whether a launch with nothing published would let Claude Code pick a model at another company. In doubt: yes. */
  async #wouldGuess(login: string | undefined): Promise<boolean> {
    const { unpublished } = this.deps;
    const kind = kindOrUndefined(CLAUDE_CODE);
    if (login === undefined || unpublished === undefined || kind === undefined) return false;
    return await unpublished.needsItsModels(login, kind).catch(() => true);
  }

  /** The model variable of a resumed conversation that had moved to another of the runtime's models; nothing otherwise. */
  async #resumed(
    spec: Parameters<LaunchPartSource['parts']>[0],
    windows: ModelWindows,
  ): Promise<Readonly<Record<string, string>>> {
    if (spec.model !== undefined || spec.harnessConversation === undefined) return {};
    const reported = await this.deps.lastModel?.(spec.ferret).catch(() => undefined);
    if (reported === undefined) return {};
    const model = resumedModel(
      reported,
      windows.models.map(listed => listed.id),
    );
    return model === undefined ? {} : { [CLAUDE_MODEL]: model };
  }

  /** The `launch.parts` source: the checked login's compaction trigger, from the snapshot. */
  readonly parts: LaunchPartSource = {
    required: true,
    parts: async (spec): Promise<readonly LaunchPart[]> => {
      if (spec.harness !== CLAUDE_CODE || spec.runtime === undefined) return [];
      const checked = this.#checked.get(spec.ferret);
      this.#checked.delete(spec.ferret);
      if (checked === undefined || checked.runtime !== spec.runtime)
        throw new LaunchPartsRefusal(
          `the login settings of runtime ${spec.runtime} were not checked for this launch, so the ferret was not started`,
        );
      const facts = checked.facts;
      if (facts === undefined || facts.kind !== kindOrUndefined(spec.harness)) return [];
      // v4's `resolveCompactAt`: the ferret's own value over the login's default, and nothing the model cannot honour; on Auto a
      // model known to hold 1M gets 1M (Claude's 400k screen), any other model stays on Auto (docs/launch-settings.md).
      const at = launchCompactAt({
        own: spec.compactAt,
        accountDefault: facts.compactAt,
        window: launchContextWindow(spec.harness, spec.model, facts.windows),
      });
      const organizationType =
        spec.login === undefined ? undefined : await this.deps.organizationType?.(spec.login).catch(() => undefined);
      return [
        ...(at === undefined ? [] : [{ kind: 'compact' as const, at }]),
        // A conversation that goes on keeps the model it is on by itself, but only while nothing names another (measured).
        ...(facts.startModel === undefined || spec.model !== undefined || spec.harnessConversation !== undefined
          ? []
          : [{ kind: 'model' as const, model: facts.startModel }]),
        ...(facts.modelEnv === undefined
          ? []
          : [{ kind: 'env' as const, env: { ...facts.modelEnv, ...(await this.#resumed(spec, facts.windows)) } }]),
        ...(organizationType === undefined ? [] : [{ kind: 'account' as const, organizationType }]),
      ];
    },
  };
}
