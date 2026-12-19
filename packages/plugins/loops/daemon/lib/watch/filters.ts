/**
 * THE WATCH'S TWO FILTERS (E13): the decision API, then the cheap model, asked ONLY when the fixed rules leave a doubt and the
 * watch switched the filter on. This file asks and parses; it never decides. What the verdicts MEAN (the confidence floor, the
 * order, "when in doubt, wake") is Part D's `decideWatch`, which the step calls with what is returned here.
 *
 * Every path that cannot answer returns nothing, and nothing is doubt, and doubt wakes the lead:
 *  - the Warden is off, the key is not named, the hour's allowance is spent, the call failed (the port answers `null`);
 *  - the port throws, or answers something that is not a verdict (parsed again here with Part D's `VerdictSchema`);
 *  - the reading is empty (no text and no number): there is nothing to ask about.
 * The model is asked only if the API gave no confident verdict, so a confident API answer costs one call, not two.
 */
import {
  evaluateRules,
  MIN_CONFIDENCE,
  type Observation,
  type Verdict,
  VerdictSchema,
  type WatchDecisionApi,
  type WatchDecisionRequest,
  type WatchSpec,
  type WatchStats,
} from '../../../contract/index.ts';

const QUESTION =
  'A watch checks one thing on a timer and its fixed rules could not tell whether this reading is routine. ' +
  'Does the reading show something the lead ferret must be woken about now?';

export interface Verdicts {
  readonly api?: Verdict;
  readonly model?: Verdict;
}

export interface FilterInput {
  readonly spec: WatchSpec;
  readonly stats: WatchStats;
  readonly observation: Observation;
}

/** Whether a filter could matter: the watch asked for one, the probe worked, and the fixed rules neither hit nor passed. */
export const needsFilter = ({ spec, stats, observation }: FilterInput): boolean =>
  (spec.decisionApi || spec.modelFilter) &&
  observation.status === 'ok' &&
  evaluateRules(spec.rules, observation, stats).kind === 'doubt' &&
  (observation.text !== undefined || observation.value !== undefined);

const requestOf = ({ spec, stats, observation }: FilterInput): WatchDecisionRequest => ({
  case: 'watch',
  text: observation.text ?? '',
  context: {
    question: QUESTION,
    facts: {
      probe: spec.probe.kind,
      checks: stats.checks,
      wakes: stats.wakes,
      quietRun: stats.quietRun,
      ...(observation.exitCode === undefined ? {} : { exitCode: observation.exitCode }),
      ...(observation.value === undefined ? {} : { value: observation.value }),
      ...(observation.label === undefined ? {} : { label: observation.label }),
      ...(observation.unit === undefined ? {} : { unit: observation.unit }),
      ...(observation.truncated === true ? { clipped: true } : {}),
    },
  },
});

export class WatchFilters {
  constructor(
    private readonly decisions: () => WatchDecisionApi | undefined,
    private readonly warn: (what: string, detail: Readonly<Record<string, string>>) => void,
  ) {}

  async ask(input: FilterInput): Promise<Verdicts> {
    const port = this.decisions();
    if (port === undefined || !needsFilter(input)) return {};
    const request = requestOf(input);
    const api = input.spec.decisionApi ? await this.one(() => port.decide(request)) : undefined;
    if (api !== undefined && api.confidence >= MIN_CONFIDENCE) return { api };
    const model = input.spec.modelFilter ? await this.one(() => port.decideCheap(request)) : undefined;
    return { ...(api === undefined ? {} : { api }), ...(model === undefined ? {} : { model }) };
  }

  /** One ask, read as a verdict or as nothing. A throw is nothing: the watch doubts, it never stops. */
  private async one(call: () => Promise<unknown>): Promise<Verdict | undefined> {
    try {
      const parsed = VerdictSchema.safeParse(await call());
      return parsed.success ? parsed.data : undefined;
    } catch (error) {
      this.warn('a watch filter could not be asked', { error: String(error) });
      return undefined;
    }
  }
}
