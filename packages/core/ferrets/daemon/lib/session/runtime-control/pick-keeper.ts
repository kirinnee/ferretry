import { type FrozenJsonValue, jsonObject } from '@ferretry/std';
import type { FerretDetails, FerretId, RuntimeModelCatalog } from '../../../../contract/index.ts';
import { loginMoveEffort } from '../../../../contract/move-effort.ts';
import type { SessionState } from '../../protocol/session.ts';
import { effortTypedByHand } from '../launch/current.ts';
import type { DirectChange } from './direct.ts';

/** Where a pick is written, and what is asked before: the wiring binds each to its one owner. */
export interface PickKeeperPorts {
  readonly now: () => string;
  /** What the ferret's own runtime serves; nothing where it cannot say. */
  readonly served: (ferret: FerretId) => Promise<RuntimeModelCatalog | undefined>;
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
  /** Whether every level this ferret's harness names is the one its session stands on (`TranscriptReader.namesStandingEffort`). */
  readonly namesStandingEffort: (ferret: FerretId) => boolean;
  /** Said when a level typed by hand could not be written. */
  readonly notKept: (ferret: FerretId, error: unknown) => void;
}

/**
 * THE ONE WRITER OF WHAT A RUNNING FERRET WAS SWITCHED TO, by Ferretry or by hand, written where each reader of it looks: its start
 * options (a resume starts the agent with them), the launch basis (so the change is not then called "restart needed") and its
 * session document (the readout, the list, Usage, a move).
 */
export class PickKeeper {
  /** When a model was last picked on a running ferret, in this daemon's life: only until the harness answers once on the new model. */
  readonly #modelPicked = new Map<string, string>();

  constructor(private readonly ports: PickKeeperPorts) {}

  modelPickedAt(ferret: string): string | undefined {
    return this.#modelPicked.get(ferret);
  }

  async record(ferret: FerretId, change: DirectChange): Promise<void> {
    const { model } = change;
    if (model !== undefined) this.#modelPicked.set(ferret, this.ports.now());
    const before = this.ports.details(ferret);
    const { effort: held, ...kept } = before?.options ?? {};
    // Each document is judged on the level IT holds: one of them may hold a level the other never had.
    const carried = model === undefined ? (level: string | undefined) => level : await this.#carrier(ferret, model);
    const effort = change.effort ?? carried(held);
    await this.ports.writeDetails(ferret, {
      ...before,
      options: { ...kept, ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }) },
    });
    if (model !== undefined) await this.ports.rebase(ferret, model);
    await this.ports.updateConfig(ferret, current => {
      const { launchReasoningEffort: stood, ...config } = jsonObject(current) ?? {};
      const level = change.effort ?? carried(typeof stood === 'string' ? stood : undefined);
      return {
        ...config,
        ...(model === undefined ? {} : { model, modelHint: model, launchModelSource: 'requested' }),
        ...(level === undefined ? {} : { launchReasoningEffort: level }),
      };
    });
  }

  /**
   * A LEVEL TYPED BY HAND (`/effort`) is a pick like any other, where the harness's transcript names nothing but the standing level.
   * Judged under the ferret's own key, so a change Ferretry is making at that moment is written first and is not taken for one.
   */
  async reported(
    ferret: FerretId,
    before: Pick<SessionState, 'observedModel' | 'observedReasoningEffort' | 'observedModelAt'>,
    now: { readonly model?: string; readonly reasoningEffort?: string },
  ): Promise<void> {
    if (now.reasoningEffort === undefined || !this.ports.namesStandingEffort(ferret)) return;
    try {
      await this.ports.exclusive(ferret, async () => {
        const picked = this.ports.details(ferret)?.options?.effort;
        const effort = effortTypedByHand(picked, this.ports.launchedAt(ferret), before, now);
        if (effort !== undefined) await this.record(ferret, { effort });
      });
    } catch (error) {
      this.ports.notKept(ferret, error);
    }
  }

  /** A level picked before goes on only where the new model is known to take it, as at a move. */
  async #carrier(ferret: FerretId, model: string): Promise<(level: string | undefined) => string | undefined> {
    const served = await this.ports.served(ferret).catch(() => undefined);
    const choice = served?.choices.find(entry => entry.value === model);
    const target =
      choice === undefined
        ? undefined
        : { catalog: served?.catalog !== undefined, efforts: choice.reasoningEfforts.map(level => level.value) };
    return level => loginMoveEffort(level, target);
  }
}
