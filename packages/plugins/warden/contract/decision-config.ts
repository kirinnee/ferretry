/**
 * `decisionApi` in `warden.yaml` (Warden piece 37): the hosted yes/no model the Warden's triage AND Work's watches share.
 *
 * It is the kernel's to spend through, not a setting: like `jev` it is not part of {@link WardenConfig} and a settings save
 * never writes it. The Jev key is named in ONE place, `jev.key: ${secret:JEV_API_KEY}`; this block holds no key reference of
 * its own. The port spends only when that key is named AND the owner set `enabled: true` here (held for the owner, like every
 * other spend switch). Either one missing, every ask answers "no answer" and nothing leaves the machine.
 *
 * Every key is optional: what the file leaves out is the default's ({@link effectiveDecisionApi}).
 */
import { z } from 'zod';
import { asksWords, percent } from './held-words.ts';

/** The providers the block can name. One today; the wire is Jev's (System One). */
export const DECISION_API_PROVIDERS = ['jev'] as const;
export const DEFAULT_DECISION_ENDPOINT = 'https://api.typesafe.ai/v1/systemone';
export const DEFAULT_DECISION_MODEL = 'jev-latest';

export const DEFAULT_DECISION_HANDOFF = 0.8;

const ModelName = z.string().min(1).max(100);

export const DecisionApiFileSchema = z.strictObject({
  provider: z.enum(DECISION_API_PROVIDERS).optional(),
  /** `https:` only; the kernel still sends only to a host the manifest's `network` names. */
  endpoint: z
    .url({ protocol: /^https$/u })
    .max(512)
    .optional(),
  /** Whether the port may spend the Jev key `jev.key` names. Off unless the owner turns it on. */
  enabled: z.boolean().optional(),
  /** The model the decision API asks. */
  model: ModelName.optional(),
  /** The cheap model a watch's model filter asks (`decideCheap`). Unset: there is no cheap model and `decideCheap` answers nothing. */
  cheapModel: ModelName.optional(),
  /**
   * An answer below this confidence is handed on (no answer), to the next filter or to the lead. It may not go below the
   * default 0.8: Work's watches ignore any verdict under that, so a lower bar would promise what no caller honours.
   */
  handoffConfidence: z.number().min(DEFAULT_DECISION_HANDOFF).max(1).optional(),
  timeoutMs: z.number().int().min(500).max(10_000).optional(),
  /** The most asks in any hour, all callers together: a watch every 30 s must not become an open bill. */
  callsPerHour: z.number().int().min(1).max(600).optional(),
});
export type DecisionApiFile = z.infer<typeof DecisionApiFileSchema>;

export const DEFAULT_DECISION_TIMEOUT_MS = 3000;
export const DEFAULT_DECISION_CALLS_PER_HOUR = 60;

/** What the block means with every default laid in. `named` is whether `jev.key` names the key; `enabled` is the block's own switch. */
export interface DecisionApiSettings {
  readonly named: boolean;
  readonly enabled: boolean;
  readonly provider: (typeof DECISION_API_PROVIDERS)[number];
  readonly endpoint: string;
  readonly model: string;
  readonly cheapModel: string | undefined;
  readonly handoffConfidence: number;
  readonly timeoutMs: number;
  readonly callsPerHour: number;
}

export const effectiveDecisionApi = (file: DecisionApiFile | undefined, jevKeyNamed: boolean): DecisionApiSettings => ({
  named: jevKeyNamed,
  enabled: file?.enabled === true,
  provider: file?.provider ?? 'jev',
  endpoint: file?.endpoint ?? DEFAULT_DECISION_ENDPOINT,
  model: file?.model ?? DEFAULT_DECISION_MODEL,
  cheapModel: file?.cheapModel,
  handoffConfidence: file?.handoffConfidence ?? DEFAULT_DECISION_HANDOFF,
  timeoutMs: file?.timeoutMs ?? DEFAULT_DECISION_TIMEOUT_MS,
  callsPerHour: file?.callsPerHour ?? DEFAULT_DECISION_CALLS_PER_HOUR,
});

/** The model a decision asks, and the cheaper one it falls back to when the first gives no clear answer (decision.ts). */
const modelWords = (settings: DecisionApiSettings): string =>
  settings.cheapModel === undefined
    ? settings.model
    : `${settings.model}, and ${settings.cheapModel} when ${settings.model} gives no clear answer`;

/**
 * Which edits of `decisionApi` LOOSEN what the warden may spend or send (held for the owner, like every loosening of
 * `warden.yaml`). Turning the port on, aiming it elsewhere, asking another model, answering at a lower confidence and allowing more
 * asks an hour each widen it; the opposite moves never do.
 */
export function decisionApiLoosens(
  before: DecisionApiFile | undefined,
  after: DecisionApiFile | undefined,
): readonly string[] {
  // Only the block's own edits are compared, so the key's naming (`jev.key`, held on its own) is the same on both sides.
  const was = effectiveDecisionApi(before, true);
  const now = effectiveDecisionApi(after, true);
  const out: string[] = [];
  if (!was.enabled && now.enabled) out.push('The Warden and Work may spend the Jev key on yes/no questions');
  if (now.endpoint !== was.endpoint) out.push(`Decisions are sent to another address: ${now.endpoint}`);
  if (now.model !== was.model || now.cheapModel !== was.cheapModel)
    out.push(`Decisions ask another model: ${modelWords(now)} (was ${modelWords(was)})`);
  if (now.handoffConfidence < was.handoffConfidence)
    out.push(
      `Decisions are answered at ${percent(now.handoffConfidence)} confidence (was ${percent(was.handoffConfidence)})`,
    );
  if (now.callsPerHour > was.callsPerHour)
    out.push(`Up to ${asksWords(now.callsPerHour)} an hour are allowed (was ${String(was.callsPerHour)})`);
  return out;
}
