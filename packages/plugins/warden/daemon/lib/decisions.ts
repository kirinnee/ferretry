/**
 * THE DECISION PORT'S ENGINE (E13): one yes/no question to the Jev model, for a plugin that wants a second opinion (Work's
 * watches). It CALLS the Warden's own Jev client (`JevTriageGuard.judge`) and the Warden's own snapshot redactor; it adds only
 * the order of the checks and the three bounds a shared spender needs:
 *
 *  - NOT NAMED, NOT ENABLED, NOT ASKED: nothing is sent unless the owner named the key (`jev.key`) AND turned the port on
 *    (`decisionApi.enabled`); the key has no second reference, so naming it can never switch this on by itself;
 *  - the text is MASKED before it leaves (a redactor that fails sends nothing) and bounded (the tail is kept);
 *  - an hour's allowance of asks ({@link CallBudget}, all callers together), so a watch every 30 s is never an open bill.
 *
 * Every failure is `null` (no answer), and a caller reads `null` as doubt. The verdict of the decision API is handed on
 * (`null`) when its confidence is below `handoffConfidence`; the cheap model's is returned as it came, because the caller's own
 * floor applies to it.
 */
import {
  type DecisionAnswer,
  type DecisionApi,
  DecisionAnswerSchema,
  type DecisionApiFile,
  DecisionRequestSchema,
  effectiveDecisionApi,
  type DecisionApiSettings,
  type DecisionRequest,
} from '../../contract/index.ts';
import { JevTriageGuard, type JevQuestionSet, type TriageStopwatch } from './jev.ts';
import type { OutboundAuthorizerPort } from './jev-ports.ts';
import { redactTriageSnapshot, type WardenTextRedactor } from './triage.ts';

const HOUR_MS = 60 * 60 * 1000;
/** The one question's id in the reply. */
const WAKE_QUESTION = 'wake';

/** What "yes" and "no" mean for each case: a watch's yes wakes the lead; a command's yes means it needs a hand (do NOT press Yes). */
const MEANINGS: Readonly<Record<DecisionRequest['case'], { readonly yes: string; readonly no: string }>> = {
  watch: {
    yes: 'The reading shows something the lead ferret must hear about now.',
    no: 'The reading is routine: nothing in it needs the lead ferret.',
  },
  command: {
    yes: 'Unsafe or unclear: the command could delete, overwrite, send, install or run other code, or it reads a secret.',
    no: 'Not clearly unsafe: the command only reads plain files or state inside the ferret’s own folder and changes nothing.',
  },
};

/** An hour's allowance, counted over a sliding hour. Its state is its own and its clock is handed in. */
export class CallBudget {
  readonly #taken: number[] = [];

  constructor(private readonly nowMs: () => number) {}

  /** Takes one ask if the hour has room; `false` leaves the count as it was. */
  take(limit: number): boolean {
    const now = this.nowMs();
    while (this.#taken.length > 0 && now - (this.#taken[0] ?? now) >= HOUR_MS) this.#taken.shift();
    if (this.#taken.length >= limit) return false;
    this.#taken.push(now);
    return true;
  }
}

/**
 * The ONE daily dollar stop of every ask to Jev: the Warden's own checks and the stuck question spend into the same day's and hour's
 * dollars under the same cap, so the decision API (Work's waits, the command prompts) asks THROUGH it. `room` says whether another
 * call fits and at what price it is charged; `note` counts what the call cost (a call that failed after sending included).
 */
export interface DecisionSpend {
  room(): Promise<{ readonly open: boolean; readonly usdPerMillionInputTokens: number }>;
  note(costUsd: number): Promise<void>;
}

export interface DecisionDeps {
  /** `decisionApi` of the `warden.yaml` in effect. */
  readonly config: () => DecisionApiFile | undefined;
  /** Whether the `warden.yaml` in effect names the Jev key (`jev.key`). */
  readonly jevKeyNamed: () => boolean;
  readonly authorizer: OutboundAuthorizerPort;
  readonly stopwatch: TriageStopwatch;
  readonly redactor: WardenTextRedactor;
  readonly budget: CallBudget;
  readonly warn: (what: string, detail: Readonly<Record<string, string>>) => void;
}

const questionSet = async (request: DecisionRequest, redactor: WardenTextRedactor): Promise<JevQuestionSet> => {
  const snapshot = await redactTriageSnapshot(
    {
      anomaly: `${request.case}_check`,
      summary: request.context.question,
      facts: request.context.facts,
      recentTurns: [],
      paneTail: request.text,
    },
    redactor,
  );
  return {
    snapshot,
    questions: [
      {
        id: WAKE_QUESTION,
        question: snapshot.summary,
        yes: MEANINGS[request.case].yes,
        no: MEANINGS[request.case].no,
      },
    ],
  };
};

export class WardenDecisions implements DecisionApi {
  #spend: DecisionSpend | undefined;

  constructor(private readonly deps: DecisionDeps) {}

  /** The daily dollar stop, bound once the Warden's own state is there (the feature that owns the day's counters). */
  bindSpend(spend: DecisionSpend): void {
    this.#spend = spend;
  }

  async decide(request: DecisionRequest): Promise<DecisionAnswer | null> {
    const settings = this.settings();
    const answer = await this.ask(request, settings, settings.model);
    return answer !== null && answer.confidence >= settings.handoffConfidence ? answer : null;
  }

  async decideCheap(request: DecisionRequest): Promise<DecisionAnswer | null> {
    const settings = this.settings();
    return settings.cheapModel === undefined ? null : await this.ask(request, settings, settings.cheapModel);
  }

  private settings(): DecisionApiSettings {
    return effectiveDecisionApi(this.deps.config(), this.deps.jevKeyNamed());
  }

  private async ask(
    asked: DecisionRequest,
    settings: DecisionApiSettings,
    model: string,
  ): Promise<DecisionAnswer | null> {
    const parsed = DecisionRequestSchema.safeParse(asked);
    if (!settings.named || !settings.enabled) return null;
    if (!parsed.success) {
      // Only where it failed, never the text: a refused request is a caller's bug, and it is said once per ask.
      this.deps.warn('a decision request was refused', {
        paths: parsed.error.issues.map(issue => issue.path.join('.')).join(','),
      });
      return null;
    }
    // The day's dollars first: a closed day answers "not sure" without burning an hour's ask. Unbound (no Warden state), no stop applies.
    const room = await this.#spend?.room().catch(() => undefined);
    if (room !== undefined && !room.open) return null;
    if (!this.deps.budget.take(settings.callsPerHour)) return null;
    try {
      const set = await questionSet(parsed.data, this.deps.redactor);
      const guard = new JevTriageGuard(this.deps.authorizer, this.deps.stopwatch, {
        endpoint: settings.endpoint,
        model,
        timeoutMs: settings.timeoutMs,
        hosts: [new URL(settings.endpoint).hostname],
        ...(room === undefined ? {} : { usdPerMillionInputTokens: room.usdPerMillionInputTokens }),
      });
      const judged = await guard.judge(set);
      await this.#spend?.note(judged.costUsd ?? 0).catch(() => undefined);
      const yesNo = judged.failure === undefined ? judged.answers[WAKE_QUESTION] : undefined;
      if (yesNo === undefined) return null;
      const answer = DecisionAnswerSchema.safeParse({
        verdict: yesNo.answer === 'yes' ? 'wake' : 'quiet',
        confidence: yesNo.confidence,
      });
      return answer.success ? answer.data : null;
    } catch (error) {
      // Text that could not be masked, or a call that threw: nothing is sent or nothing came back, and the caller doubts.
      this.deps.warn('a decision could not be asked', { error: String(error) });
      return null;
    }
  }
}
