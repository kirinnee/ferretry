/**
 * THE BROWSER'S HALF OF THE RULES ROUTES (`GET|POST /v1/ferrets/:ferretId/agenda-rules`, `contract/rules.ts`): what a ferret
 * keeps of the owner's standing words, read and changed through the one guarded client. No store of its own: every list the
 * panel draws is what the daemon last answered. The actor (owner or ferret) is the daemon's call from the credential; this file
 * sends no `writtenBy`.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { z } from 'zod';

/** `subscribe` is for one thing: the panel reads the rules again when the ferret's asks change (`AsksChangedV2`). */
export type RulesClient = Pick<PluginClient, 'call' | 'subscribe'>;

const RULES_ROUTE = 'GET /v1/ferrets/:ferretId/agenda-rules';
const CHANGE_ROUTE = 'POST /v1/ferrets/:ferretId/agenda-rules';

/** The longest a rule is: the contract's one number (`RULE_MAX_CHARACTERS`), not a copy of it. */
export { RULE_MAX_CHARACTERS as RULE_WORDS_MAX } from '../../../contract/rules.ts';

/** One rule as the app reads it. Loose on purpose: a later field (`source`) must not make the whole list unreadable. */
const RuleRowSchema = z.looseObject({
  id: z.string().min(1),
  words: z.string(),
  at: z.string(),
  writtenBy: z.enum(['ferret', 'owner']),
  /** Where the words come from (`owner-message` | `ferret-note`, set by the daemon). */
  source: z.string().optional(),
  /** On a rule that waits: the rule in force it takes over from with the owner's yes. */
  replaces: z.string().optional(),
});
export type RuleRow = z.infer<typeof RuleRowSchema>;

const RulesSchema = z.looseObject({
  inForce: z.array(z.unknown()),
  waiting: z.array(z.unknown()),
  damaged: z.string().optional(),
  agendaItem: z.string().optional(),
});

/** The rules that wait for the owner's yes and those in force, and how many rows this app could not read; or the daemon's sentence when the rules file is damaged. */
export interface RulesNow {
  readonly waiting: readonly RuleRow[];
  readonly inForce: readonly RuleRow[];
  readonly unreadable: number;
  readonly damaged: string | undefined;
  readonly agendaItem?: string;
}

function nowOf(raw: unknown): RulesNow {
  const body = RulesSchema.parse(raw);
  let unreadable = 0;
  const rowsOf = (rows: readonly unknown[]): RuleRow[] =>
    rows.flatMap(row => {
      const parsed = RuleRowSchema.safeParse(row);
      if (!parsed.success) unreadable += 1;
      return parsed.success ? [parsed.data] : [];
    });
  const waiting = rowsOf(body.waiting);
  const inForce = rowsOf(body.inForce);
  return {
    waiting,
    inForce,
    unreadable,
    damaged: body.damaged,
    ...(body.agendaItem === undefined ? {} : { agendaItem: body.agendaItem }),
  };
}

/**
 * The rules now, read QUIET (a page that merely opens never raises a passkey prompt). `undefined` is "draw nothing":
 * a daemon without the route, a refusal of the read, an answer this app does not understand. The panel never says why a read
 * failed, because a ferret with no rules and an older daemon look the same to the owner and both want no empty box.
 */
export async function readRules(client: RulesClient, ferretId: string): Promise<RulesNow | undefined> {
  try {
    return nowOf(await client.call(RULES_ROUTE, { params: { ferretId }, quiet: true }));
  } catch {
    return undefined;
  }
}

/** What the owner can do: Approve the rules that are on the screen, by number; Change is `replace`, Remove is `drop`. */
export type RuleChange =
  | { readonly action: 'approve'; readonly ids: readonly string[] }
  | { readonly action: 'replace'; readonly id: string; readonly words: string }
  | { readonly action: 'drop'; readonly id: string };

/**
 * One change, sent ONCE per press (one fresh request id per call; a second press is a second request). A refusal rejects with the
 * daemon's own sentence, shown as it is. An answer is an act, so the client asks for the passkey itself when the daemon wants it.
 * Resolves with the list the daemon answers.
 */
export async function changeRule(client: RulesClient, ferretId: string, change: RuleChange): Promise<RulesNow> {
  const headers = { 'x-fy-request-id': crypto.randomUUID() };
  return nowOf(await client.call(CHANGE_ROUTE, { params: { ferretId }, body: change, headers }));
}
