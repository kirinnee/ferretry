/**
 * `decisionApi` in `warden.yaml` (Warden piece 37): the hosted yes/no model the Warden's triage AND Work's watches share.
 *
 * It is the kernel's to spend through, not a setting: like `jev` it is not part of {@link WardenConfig}, a settings save never
 * writes it, and it does nothing until the OWNER names the key (`key: ${secret:JEV_API_KEY}`, held for the owner when anybody
 * else writes it). Unnamed, every ask answers "no answer" and nothing leaves the machine.
 *
 * Every key is optional: what the file leaves out is the default's ({@link effectiveDecisionApi}).
 */
import { z } from 'zod';
import { WARDEN_JEV_KEY_REFERENCE } from './jev-key.ts';

/** The providers the block can name. One today; the wire is Jev's (System One). */
export const DECISION_API_PROVIDERS = ['jev'] as const;
export const DEFAULT_DECISION_ENDPOINT = 'https://api.typesafe.ai/v1/systemone';
export const DEFAULT_DECISION_MODEL = 'jev-latest';

const ModelName = z.string().min(1).max(100);

export const DecisionApiFileSchema = z.strictObject({
  provider: z.enum(DECISION_API_PROVIDERS).optional(),
  /** `https:` only; the kernel still sends only to a host the manifest's `network` names. */
  endpoint: z
    .url({ protocol: /^https$/u })
    .max(512)
    .optional(),
  key: z.literal(WARDEN_JEV_KEY_REFERENCE).optional(),
  /** The model the decision API asks. */
  model: ModelName.optional(),
  /** The cheap model a watch's model filter asks (`decideCheap`). Unset: there is no cheap model and `decideCheap` answers nothing. */
  cheapModel: ModelName.optional(),
  /** An answer below this confidence is handed on (no answer), to the next filter or to the lead. */
  handoffConfidence: z.number().min(0.5).max(1).optional(),
  timeoutMs: z.number().int().min(500).max(10_000).optional(),
  /** The most asks in any hour, all callers together: a watch every 30 s must not become an open bill. */
  callsPerHour: z.number().int().min(1).max(600).optional(),
});
export type DecisionApiFile = z.infer<typeof DecisionApiFileSchema>;

export const DEFAULT_DECISION_HANDOFF = 0.8;
export const DEFAULT_DECISION_TIMEOUT_MS = 3000;
export const DEFAULT_DECISION_CALLS_PER_HOUR = 60;

/** What the block means with every default laid in. `named` is whether the owner named the key. */
export interface DecisionApiSettings {
  readonly named: boolean;
  readonly provider: (typeof DECISION_API_PROVIDERS)[number];
  readonly endpoint: string;
  readonly model: string;
  readonly cheapModel: string | undefined;
  readonly handoffConfidence: number;
  readonly timeoutMs: number;
  readonly callsPerHour: number;
}

export const effectiveDecisionApi = (file: DecisionApiFile | undefined): DecisionApiSettings => ({
  named: file?.key === WARDEN_JEV_KEY_REFERENCE,
  provider: file?.provider ?? 'jev',
  endpoint: file?.endpoint ?? DEFAULT_DECISION_ENDPOINT,
  model: file?.model ?? DEFAULT_DECISION_MODEL,
  cheapModel: file?.cheapModel,
  handoffConfidence: file?.handoffConfidence ?? DEFAULT_DECISION_HANDOFF,
  timeoutMs: file?.timeoutMs ?? DEFAULT_DECISION_TIMEOUT_MS,
  callsPerHour: file?.callsPerHour ?? DEFAULT_DECISION_CALLS_PER_HOUR,
});

/**
 * Which edits of `decisionApi` LOOSEN what the warden may spend or send (held for the owner, like every loosening of
 * `warden.yaml`). Naming the key, aiming it elsewhere, asking another model, answering at a lower confidence and allowing more
 * asks an hour each widen it; the opposite moves never do.
 */
export function decisionApiLoosens(
  before: DecisionApiFile | undefined,
  after: DecisionApiFile | undefined,
): readonly string[] {
  const was = effectiveDecisionApi(before);
  const now = effectiveDecisionApi(after);
  const out: string[] = [];
  if (!was.named && now.named) out.push('the decision API may spend the Jev key');
  if (now.endpoint !== was.endpoint) out.push('the decision API is aimed at another address');
  if (now.model !== was.model || now.cheapModel !== was.cheapModel) out.push('the decision API asks another model');
  if (now.handoffConfidence < was.handoffConfidence) out.push('the decision API answers at a lower confidence');
  if (now.callsPerHour > was.callsPerHour) out.push('more decision API asks an hour are allowed');
  return out;
}
