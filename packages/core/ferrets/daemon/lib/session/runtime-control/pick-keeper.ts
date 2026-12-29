import { type FrozenJsonValue, jsonObject } from '@ferretry/std';
import type { FerretDetails, FerretId, RuntimeModelCatalog } from '../../../../contract/index.ts';
import { loginMoveEffort } from '../../../../contract/move-effort.ts';
import type { SetEffort } from '../observer/observed-runtime.ts';
import type { DirectChange } from './direct.ts';

/** Where a pick is written, and what is asked before: the wiring binds each to its one owner. */
export interface PickKeeperPorts {
  readonly now: () => string;
  /** What the ferret's own runtime serves; nothing where it cannot say. */
  readonly served: (ferret: FerretId) => Promise<RuntimeModelCatalog | undefined>;
  /** The model the ferret runs; nothing where that is not known. */
  readonly runs: (ferret: FerretId) => Promise<string | undefined>;
  readonly details: (ferret: FerretId) => FerretDetails | undefined;
  /** When the ferret's present run was launched; nothing where that is not recorded. */
  readonly launchedAt: (ferret: FerretId) => string | undefined;
  readonly writeDetails: (ferret: FerretId, details: FerretDetails) => Promise<void>;
  /** Writes the model into the ferret's launch basis, where it has one. */
  readonly rebase: (ferret: FerretId, model: string) => Promise<void>;
  readonly updateConfig: (
    ferret: FerretId,
    change: (current: FrozenJsonValue) => Record<string, unknown>,
  ) => Promise<unknown>;
  /** Runs under the ferret's own key, behind a change Ferretry is making at that moment. */
  readonly exclusive: (ferret: FerretId, work: () => Promise<void>) => Promise<void>;
  /** Said when a level set by hand could not be written. */
  readonly notKept: (ferret: FerretId, error: unknown) => void;
}

/** What becomes of the level a document holds. */
type LevelRule = (held: string | undefined) => string | undefined;

/** The word that gives a pick up: the model's own level again. */
const BACK_TO_THE_MODELS_OWN = 'auto';

/**
 * THE ONE WRITER OF WHAT A RUNNING FERRET WAS SWITCHED TO, by Ferretry or by hand, written where each reader of it looks: its start
 * options (a resume starts the agent with them), the launch basis (so the change is not then called "restart needed") and its
 * session document (the readout, the list, Usage, a move).
 */
export class PickKeeper {
  /** When a model was last picked on a running ferret, in this daemon's life: only until the harness answers once on the new model. */
  readonly #modelPicked = new Map<string, string>();
  /** The instant of the newest level set by hand that was judged, per ferret: each is judged once, whatever came of it. */
  readonly #judged = new Map<string, string>();

  constructor(private readonly ports: PickKeeperPorts) {}

  modelPickedAt(ferret: string): string | undefined {
    return this.#modelPicked.get(ferret);
  }

  async record(ferret: FerretId, change: DirectChange): Promise<void> {
    const { model, effort } = change;
    if (model !== undefined) this.#modelPicked.set(ferret, this.ports.now());
    const level: LevelRule =
      effort !== undefined ? () => effort : model === undefined ? held => held : await this.#takenBy(ferret, model);
    await this.#write(ferret, model, level);
  }

  /**
   * A LEVEL SET BY HAND in the pane (`/effort`) is a pick like any other. Told again on every look and
   * judged once. Older than this launch, it is an earlier run's and what was decided since stands; one the model is known not to take is
   * no pick. Judged under the ferret's own key: a change Ferretry makes types the same command, and is written before this looks.
   */
  async set(ferret: FerretId, set: SetEffort): Promise<void> {
    if (this.#judged.get(ferret) === set.at || !this.#isNews(ferret, set)) return;
    this.#judged.set(ferret, set.at);
    try {
      await this.ports.exclusive(ferret, async () => {
        if (!this.#isNews(ferret, set)) return;
        const { level } = set;
        if (level === BACK_TO_THE_MODELS_OWN) return await this.#write(ferret, undefined, () => undefined);
        const model = await this.ports.runs(ferret);
        const taken = model === undefined ? level : (await this.#takenBy(ferret, model))(level);
        if (taken !== undefined) await this.#write(ferret, undefined, () => taken);
      });
    } catch (error) {
      this.ports.notKept(ferret, error);
    }
  }

  #isNews(ferret: FerretId, { level, at }: SetEffort): boolean {
    const launchedAt = this.ports.launchedAt(ferret);
    if (launchedAt === undefined || Date.parse(at) <= Date.parse(launchedAt)) return false;
    const picked = this.ports.details(ferret)?.options?.effort;
    return picked !== (level === BACK_TO_THE_MODELS_OWN ? undefined : level);
  }

  /** Each document is judged on the level IT holds: one of them may hold a level the other never had. */
  async #write(ferret: FerretId, model: string | undefined, rule: LevelRule): Promise<void> {
    const before = this.ports.details(ferret);
    const { effort: held, ...kept } = before?.options ?? {};
    const effort = rule(held);
    await this.ports.writeDetails(ferret, {
      ...before,
      options: { ...kept, ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }) },
    });
    if (model !== undefined) await this.ports.rebase(ferret, model);
    await this.ports.updateConfig(ferret, current => {
      const { launchReasoningEffort: stood, ...config } = jsonObject(current) ?? {};
      const level = rule(typeof stood === 'string' ? stood : undefined);
      return {
        ...config,
        ...(model === undefined ? {} : { model, modelHint: model, launchModelSource: 'requested' }),
        ...(level === undefined ? {} : { launchReasoningEffort: level }),
      };
    });
  }

  /** A level goes on only where the model is known to take it, as at a move; where nobody can say, it stands. */
  async #takenBy(ferret: FerretId, model: string): Promise<LevelRule> {
    const served = await this.ports.served(ferret).catch(() => undefined);
    const choice = served?.choices.find(entry => entry.value === model);
    const target =
      choice === undefined
        ? undefined
        : { catalog: served?.catalog !== undefined, efforts: choice.reasoningEfforts.map(level => level.value) };
    return level => loginMoveEffort(level, target);
  }
}
