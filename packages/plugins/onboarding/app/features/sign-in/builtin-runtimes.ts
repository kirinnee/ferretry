/**
 * THE BUILT-IN AGENT'S RUNTIMES, MADE BY SIGN-IN (pure planning, then the one create path).
 *
 * Ferretry (built in) has no install step and no runtime until somebody gives it a key, proxy or endpoint. When a key login for it exists,
 * this makes the runtime(s) a first ferret starts on, so a machine with only the built-in agent reaches "Start":
 *
 *   - STRICT by default (a fixed tool set, reminders, auto-compaction: it suits any model).
 *   - If the login's chosen model is on the harness contract's strong list, BOTH are made and free is named first
 *     (free is one bash tool and a short prompt, which only a strong model drives well).
 *   - Nothing is made without a key login, and nothing is made twice: a login that already has a runtime of a mode is skipped.
 *
 * The strong list is the daemon's. The app half cannot import the harness contract, so the list rides the harness view
 * (`HarnessView.builtin`) as `RegExp` sources and this only tests a model against them: it holds no list of its own.
 *
 * A runtime is one credential plus one profile, and Runtimes has ONE create path: stage a `runtime.put` (`POST /v1/runtimes/proposals`),
 * then apply exactly that change. This is that path and no second one. Every harness-side fact stays Runtimes' to refuse: a refusal
 * comes back as the daemon's own sentence and never throws.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { AccountChangeRequestSchema, ProposalApplyRequestSchema } from '@ferretry/plugin-runtimes/contract';
import { z } from 'zod';
import { HarnessViewSchema, type HarnessView } from '../../../contract/index.ts';

/** The plain profile the built-in runtimes start with: nothing layered, so nothing of anybody's setup is copied in. */
const PROFILE = 'plain';

export interface BuiltinRuntimeChange {
  /** The harness key the runtime runs (`ferretry-free` / `ferretry-strict`), as the daemon listed it. */
  readonly harness: string;
  readonly mode: 'free' | 'strict';
  readonly name: string;
}

/** Whether the model the login chose is one the daemon's strong list names. No chosen model is not strong. */
export const isStrongChoice = (tool: Pick<HarnessView, 'builtin'>, model: string | undefined): boolean =>
  model !== undefined &&
  (tool.builtin?.strongModels ?? []).some(pattern => {
    try {
      return new RegExp(pattern.source, pattern.flags).test(model);
    } catch {
      return false;
    }
  });

export interface BuiltinPlanInput {
  /** The machine's harness list (`GET /v1/onboarding`); the built-in keys are the ones that carry `builtin`. */
  readonly tools: readonly HarnessView[];
  readonly loginId: string;
  readonly model: string | undefined;
  /** The runtimes the machine already has: their names (a name is one runtime's id), harness and login. */
  readonly existing: readonly { readonly name?: string; readonly harness: string; readonly credential: string }[];
}

/** The runtimes to make for one key login, free first. Pure. */
export function planBuiltinRuntimes(input: BuiltinPlanInput): readonly BuiltinRuntimeChange[] {
  const builtin = input.tools.filter(tool => tool.builtin !== undefined);
  const strict = builtin.find(tool => tool.builtin?.mode === 'strict');
  const free = builtin.find(tool => tool.builtin?.mode === 'free');
  const wanted = [
    ...(free !== undefined && isStrongChoice(free, input.model) ? [free] : []),
    ...(strict === undefined ? [] : [strict]),
  ];
  return wanted
    .filter(tool => !input.existing.some(item => item.harness === tool.key && item.credential === input.loginId))
    .map(tool => {
      const mode = tool.builtin?.mode ?? 'strict';
      // The stored name is a lowercase slug (the daemon refuses a typed phrase) and every screen reads the runtime in words from the harness's
      // own name (O9-5), "Ferretry Free" / "Ferretry Strict". It is the harness key, and the key then the login when a second key login needs one.
      const taken = new Set(input.existing.flatMap(item => (item.name === undefined ? [] : [item.name])));
      const name = taken.has(tool.key) ? `${tool.key}-${input.loginId}` : tool.key;
      return { harness: tool.key, mode, name };
    });
}

export type BuiltinRuntimesAnswer =
  /** `names` are the runtimes made now (none when the login already had every one it needs). */
  | { readonly kind: 'made'; readonly names: readonly string[] }
  /** No key login: nothing was read or made, and "Later" stays a good answer. */
  | { readonly kind: 'later' }
  /** The machine refused, or did not answer: the sentence for the screen. */
  | { readonly kind: 'refused'; readonly sentence: string };

const ROUTES = {
  tools: 'GET /v1/onboarding',
  runtimes: 'GET /v1/runtimes',
  profiles: 'GET /v1/runtimes/profiles',
  stage: 'POST /v1/runtimes/proposals',
  apply: 'POST /v1/runtimes/proposals/:proposalId/apply',
} as const;

const ToolsSchema = z.object({ harnesses: z.array(HarnessViewSchema).optional() });
const RuntimesSchema = z.object({
  runtimes: z.array(z.object({ name: z.string(), harness: z.string(), credential: z.object({ id: z.string() }) })),
});
const ProfilesSchema = z.object({ profiles: z.array(z.object({ name: z.string() })) });
/** Only what this reads of a staged change and of its apply: the id to apply, and whether the write committed. */
const StagedSchema = z.object({ id: z.string().min(1) });
const OutcomeSchema = z.object({ outcome: z.string(), apply: z.object({ outcome: z.string() }).optional() });

const NO_ANSWER = 'This machine did not answer, so nothing was made. Check it is awake and try again.';
const sentenceOf = (cause: unknown): string =>
  cause instanceof Error && cause.message.trim() !== '' ? cause.message.trim() : NO_ANSWER;

/**
 * Makes the runtime(s) the built-in agent needs for a key login (`undefined`: there is none yet). Reads are quiet (a page mounting is not a person's
 * act); the writes are the person's, so a passkey step-up is asked by the carrier exactly as for any other setup change.
 */
export async function ensureBuiltinRuntimes(
  client: Pick<PluginClient, 'call'>,
  login: { readonly loginId: string; readonly model: string | undefined } | undefined,
): Promise<BuiltinRuntimesAnswer> {
  if (login === undefined) return { kind: 'later' };
  try {
    const [tools, runtimes, profiles] = await Promise.all([
      client.call(ROUTES.tools, { quiet: true }).then(answer => ToolsSchema.parse(answer).harnesses ?? []),
      client.call(ROUTES.runtimes, { quiet: true }).then(answer => RuntimesSchema.parse(answer).runtimes),
      client.call(ROUTES.profiles, { quiet: true }).then(answer => ProfilesSchema.parse(answer).profiles),
    ]);
    const plan = planBuiltinRuntimes({
      tools,
      loginId: login.loginId,
      model: login.model,
      existing: runtimes.map(runtime => ({
        name: runtime.name,
        harness: runtime.harness,
        credential: runtime.credential.id,
      })),
    });
    // The first change makes the plain profile when the machine has none; the rest reuse it.
    let profileExists = profiles.some(profile => profile.name === PROFILE);
    const names: string[] = [];
    for (const item of plan) {
      const change = {
        kind: 'runtime.put' as const,
        name: item.name,
        credential: login.loginId,
        profile: PROFILE,
        ...(profileExists ? {} : { createPlainProfile: true as const }),
        harness: item.harness,
        create: true,
      };
      const staged = StagedSchema.parse(
        await client.call(ROUTES.stage, { body: AccountChangeRequestSchema.parse({ change }) }),
      );
      const outcome = OutcomeSchema.parse(
        await client.call(ROUTES.apply, {
          params: { proposalId: staged.id },
          body: ProposalApplyRequestSchema.parse({}),
        }),
      );
      // A runtime of a harness other than Claude Code and Codex is written by its own executor (`executed`); the fleet's own is `applied`.
      const done =
        outcome.outcome === 'executed' || (outcome.outcome === 'applied' && outcome.apply?.outcome === 'committed');
      if (!done) return { kind: 'refused', sentence: `${item.name} could not be made. Add it in Settings › Machines.` };
      profileExists = true;
      names.push(item.name);
    }
    return { kind: 'made', names };
  } catch (cause) {
    return { kind: 'refused', sentence: sentenceOf(cause) };
  }
}
