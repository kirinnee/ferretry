import type { AsksApiV2, AskSourceV2 } from '@ferretry/core-asks/contract/v2';
import type { GateApi } from '@ferretry/core-gate/contract';
import type { FerretId, KernelPorts } from '@ferretry/kernel/contract';
import type { HookInvoker, ToolHandler } from '@ferretry/kernel/manifest';
import { milliseconds } from '@ferretry/std';
import {
  InputAnswersCursorFile,
  InputPhoneApprovals,
  InputSavedLogins,
  InputSecureCopies,
  type InputTargetAdapter,
  InputRequestFiles,
  InputTargets,
  PHONE_APPROVAL_KEY,
  type PhoneApprovalProvider,
  SAVED_LOGINS_KEY,
  type SavedLoginsProvider,
  SECURE_COPY_KEY,
  type SecureCopyProvider,
} from '../contract/index.ts';
import { InputAnswerFeed } from './adapters/inputs/answer-feed.ts';
import { InputAgentNotifierAdapter, InputAsksAdapter, openInputCard } from './adapters/inputs/asks.ts';
import { InputGateAudit } from './adapters/inputs/audit.ts';
import { PhoneApprovalReach } from './adapters/inputs/phone-reach.ts';
import { SignInGrantsThroughHook } from './adapters/inputs/grants.ts';
import { ScriptRecordOnState } from './adapters/inputs/script-record.ts';
import { SavedLoginsThroughHook } from './adapters/inputs/saved-logins.ts';
import { SecureCopiesThroughHook } from './adapters/inputs/secure-copy.ts';
import { type BoundInputHolds, HeardActs, InputHoldsOverService } from './adapters/inputs/holds.ts';
import { InputStateJournal } from './adapters/inputs/journal.ts';
import { LoginProbeThroughHook, PageTargetThroughHook, TerminalTargetThroughHook } from './adapters/inputs/targets.ts';
import type { SignInGrantSource } from './lib/inputs/borrowed-grants.ts';
import { MachineScripts } from './lib/inputs/machine-scripts.ts';
import type { EphemeralValues } from './lib/inputs/ephemeral-values.ts';
import { type LoginFactSink, LoginObserver } from './lib/inputs/login-observer.ts';
import type { InputChoicePort, InputLoginPort, InputPasteRules, InputSealedPort } from './lib/inputs/ports.ts';
import type { SecretLimitsAdmin, SecretLimitsSource } from './lib/secrets/limits.ts';
import { type SecretStoreDirectory, SecretStoreTarget } from './lib/inputs/secret-store-target.ts';
import { InputRequestService } from './lib/inputs/service.ts';
import type { AgendaId } from './lib/inputs/wire.ts';
import { INPUT_REQUEST_SWEEP_MS } from './lib/inputs/sweep.ts';
import { InputTargetRouter } from './lib/inputs/target-router.ts';
import { TypedIdentities } from './lib/inputs/typed-identities.ts';
import { inputRequestRoutes } from './lib/runtime/mounts/inputs.ts';
import { inputTools } from './lib/runtime/tools/input-wait.ts';

/**
 * Who works by itself, as the service asks it: `undefined` for the owner's own ferret, else the name and job Asks describes (one that cannot be
 * read counts as one that works by itself). The ONE reading, shared by the service and the tests that run it over a real Asks.
 */
export const byItselfOf =
  (asks: Pick<AsksApiV2, 'ownerReach'>) =>
  async (ferret: string): Promise<{ readonly name?: string; readonly job?: string } | undefined> => {
    const reach = await asks.ownerReach?.(ferret).catch(() => undefined);
    if (reach?.allowed === true) return undefined;
    const who = await (asks as AsksThatDescribe).describeFerret?.(ferret).catch(() => undefined);
    return {
      ...(who?.name === undefined ? {} : { name: who.name }),
      ...(who?.job === undefined ? {} : { job: who.job }),
    };
  };

/** The read-only description Asks gives of a ferret (its callsign, and the title of its focus card), when it offers one. */
interface AsksThatDescribe {
  describeFerret?(ferret: string): Promise<{ readonly name?: string; readonly job?: string } | undefined>;
}

/**
 * THE INPUT BRIDGE (today's `bin/modules/input-requests.ts`): a ferret stuck at a password prompt, a code or a
 * question asks the owner through an input card (an ask of source `input`), and the Vault types the owner's value into
 * the terminal or page through that tool's `input.targets` adapter (§4.7), then holds the target and masks the value.
 *
 * Built synchronously inside the Vault's `build(ctx)`; the restore and the sweep are jobs (they ran from
 * `startInputHousekeeping` today). Nothing built here stores a value except the service's own in-memory map of values
 * to mask.
 */

/** What Vault's own build hands the input bridge (vault-a's half owns the redactor and the secret store). */
export interface InputsDeps {
  /** The redaction window: the one retained copy of a typed value (I9), shared with the output redactor. */
  readonly values: EphemeralValues;
  /** Masks every known secret in a line before the card shows it. */
  readonly redact: (text: string) => Promise<string>;
  /** Where a paste "as the secret NAME" is kept; absent: such a paste is unsupported. */
  readonly secretStore?: SecretStoreDirectory;
  /** The project a ferret was started in, asked of Ferrets: where a paste "into the project" lands. Absent: none. */
  readonly projectOf?: (ferret: string) => Promise<string | undefined>;
  /** The per-secret limits (`config/vault-limits`): a secret saved from a page starts with its source host as its only host. */
  readonly limits?: SecretLimitsSource & SecretLimitsAdmin;
  /**
   * A test seam over the saved logins, the card order, sign-in facts, paste rules and approved sign-ins, which are
   * Accounts' (`input.saved`, `input.secure-copy`); what is passed here wins over the hook. Absent, the hook answers.
   */
  readonly accounts?: {
    readonly logins?: InputLoginPort;
    readonly choice?: InputChoicePort;
    readonly sealed?: InputSealedPort;
    readonly rules?: InputPasteRules;
    readonly grants?: SignInGrantSource;
    readonly loginFacts?: LoginFactSink;
  };
  /** Whether a ferret has finished, so what it was given is no longer held for it; absent, none has. */
  readonly ferretEnded?: (ferret: FerretId) => Promise<boolean>;
  readonly hostName?: string;
}

/** What the rest of the Vault uses of the input bridge. */
export interface Inputs {
  readonly service: InputRequestService;
  readonly identities: TypedIdentities;
  readonly observer?: LoginObserver;
  /** The service providing `input.phone-approval` now, or nothing: a raise is then refused (fail closed). */
  readonly phone: () => PhoneApprovalProvider | undefined;
  /** The looks and the raise Accounts' approval and Browsers' tool make through the Vault port, narrowed per needer. */
  readonly phoneReach: PhoneApprovalReach;
  /** Where page scripts ran across the machine (`VaultApi.scriptRunning` / `scriptedOn`, I98). */
  readonly scripts: MachineScripts;
  /** What Browsers reported of a page, handed to the saved-logins provider if one is bound (`VaultApi.pageNoticed`). */
  readonly noticed: (report: unknown) => Promise<void>;
  /**
   * What the owner approved in advance (Accounts', through `input.saved`): told of every script Browsers runs, so no
   * standing rule fills while one runs and every rule pinned where one ran is stopped.
   */
  readonly grants: SignInGrantSource;
  /** The owner's input routes, by the keys `manifest.ts` declares: Vault's build spreads them into its `routes`. */
  readonly routes: ReturnType<typeof inputRequestRoutes>;
  /** The agent tools, by the names `manifest.ts` declares (`input_wait`): spread into Vault's `tools`. */
  readonly tools: { readonly input_wait: ToolHandler };
  /** The kernel-bound `InputHolds` Vault provides as `inputHolds`. */
  readonly holds: BoundInputHolds;
  /** Reads the owner's dismissals of an input card, from a durable cursor: at boot and on every wake-up from Asks. Never throws. */
  readonly drainAnswers: () => Promise<void>;
}

/**
 * Vault's `apply` for its own input cards: it REFUSES EVERY ANSWER. The value of an input is typed on its own form and
 * never travels as an ask answer, so no one (owner, lead or plugin) can answer a card through the generic path and have the
 * ask marked answered with nothing typed. The owner's dismissal is not an answer to refuse: Asks does not run `apply` for
 * it, and Vault reads it from the answers feed (`InputAnswerFeed`).
 */
const INPUT_CARD_REFUSAL =
  'An input is answered in its own form: open the input and type the value there. It is never sent as an answer.';
const refuseAnswer = async (): Promise<{ readonly refused: string }> => ({ refused: INPUT_CARD_REFUSAL });
const INPUT_SOURCE: AskSourceV2 = { apply: refuseAnswer };

/** The part of `build(ctx)` the input bridge reads. */
export interface InputsContext {
  readonly kernel: Pick<KernelPorts, 'clock' | 'state' | 'jobs' | 'identity' | 'log'>;
  readonly needs: { readonly asks: AsksApiV2; readonly gate: Pick<GateApi, 'audit'> };
  readonly hooks: Pick<HookInvoker, 'provider'>;
}

export function buildInputs(ctx: InputsContext, deps: InputsDeps): Inputs {
  const { clock, state, jobs, log } = ctx.kernel;
  const provider = (kind: 'terminal' | 'page'): InputTargetAdapter | undefined => {
    const found = ctx.hooks.provider(InputTargets, kind);
    return found === 'unavailable' ? undefined : found;
  };
  // Accounts' approval service, in effect now: a plugin that is off (or has no provider) leaves a raise refused.
  const phone = (): PhoneApprovalProvider | undefined => {
    const found = ctx.hooks.provider(InputPhoneApprovals, PHONE_APPROVAL_KEY);
    return found === 'unavailable' ? undefined : found;
  };
  ctx.needs.asks.registerSource(INPUT_SOURCE);
  const cardOf = async (requestId: string) => (await openInputCard(ctx.needs.asks, requestId)) as string | undefined;
  const journal = new InputStateJournal(
    state,
    cardOf,
    () => clock.now(),
    async request => await agenda.reconcile(request),
    async request => void (await agenda.reconcile(request)),
  );
  // Who a page is signing in, as the ferret typed it: plain text it held already, for the owner's card only.
  const identities = new TypedIdentities(() => clock.nowMs());
  // Secure copies and the owner's paste rules are Accounts', provided as `input.secure-copy`: looked up on every call, so an
  // Accounts that is off leaves no copy to paste and no rule to match (fail closed). A seam a test passes wins.
  const secureCopy = (): SecureCopyProvider | undefined => {
    const found = ctx.hooks.provider(InputSecureCopies, SECURE_COPY_KEY);
    return found === 'unavailable' ? undefined : found;
  };
  const copies = new SecureCopiesThroughHook(secureCopy);
  // Saved logins, the card's order and what the daemon saw after a submit are Accounts' too, provided as `input.saved`
  // and looked up on every call: an Accounts that is off offers nothing saved and every value is typed (fail closed).
  const savedLogins = (): SavedLoginsProvider | undefined => {
    const found = ctx.hooks.provider(InputSavedLogins, SAVED_LOGINS_KEY);
    return found === 'unavailable' ? undefined : found;
  };
  const saved = new SavedLoginsThroughHook(savedLogins);
  // The sign-ins the owner approved in advance are Accounts' as well (`SavedLoginsProvider.grants`), looked up on every call.
  const grants = new SignInGrantsThroughHook(savedLogins);
  const accounts = {
    sealed: copies,
    rules: copies,
    logins: saved,
    choice: saved,
    loginFacts: saved,
    grants,
    ...(deps.accounts ?? {}),
  };
  // The sign-in lock's ears: the acts the kernel tells `InputHolds.observed` after each completed act (HeardActs).
  // Its own looks after a submit go through the targets' own reads (`where`, `text`, `promptLine`); a target that
  // offers none answers "cannot tell", so no sign-in fact is kept for it.
  const observer = new LoginObserver({
    sink: accounts.loginFacts ?? { observeSignIn: async () => undefined },
    probe: new LoginProbeThroughHook(provider),
    now: () => clock.nowMs(),
    sleep: async ms => await clock.sleep(milliseconds(ms)),
  });
  // Where page scripts ran across the machine, as Browsers tells it (VaultApi.scriptRunning / scriptedOn).
  // Kept in the Vault's own state, so a standing rule is held to a script that ran before a daemon restart too; read by the restore job.
  const scripts = new MachineScripts(
    () => clock.nowMs(),
    new ScriptRecordOnState(state),
    sentence => log.warn(sentence),
  );
  // One request queue for raises, closes and reconciliation; the journal restores the producer's durable generation through it.
  const agenda = new InputAsksAdapter(ctx.needs.asks, journal);
  const acts = new HeardActs(observer, () => service.openSessions());
  const service: InputRequestService = new InputRequestService({
    observer: acts.view(observer),
    scripts,
    identities,
    target: new InputTargetRouter(
      new TerminalTargetThroughHook(provider),
      new PageTargetThroughHook(provider),
      // A secure copy pasted "as the secret NAME": the vault's management surface, which replaces a value and lists
      // names, never returns one.
      deps.secretStore === undefined ? undefined : new SecretStoreTarget(deps.secretStore, deps.projectOf, deps.limits),
    ),
    agenda,
    // A ferret that works by itself (Asks' one rule; one that cannot be read counts as one) has its card worded as Ferretry's own,
    // naming it and the job it serves from what the program holds. The owner's own ferret: `undefined`, its words as ever.
    byItself: byItselfOf(ctx.needs.asks),
    nameOf: async ferret =>
      (await (ctx.needs.asks as AsksThatDescribe).describeFerret?.(ferret).catch(() => undefined))?.name,
    notifier: new InputAgentNotifierAdapter(ctx.needs.asks),
    journal,
    audit: new InputGateAudit(ctx.needs.gate),
    clock: { now: () => clock.nowMs() },
    ids: { requestId: () => crypto.randomUUID().replaceAll('-', '') },
    timers: { after: async ms => await clock.sleep(milliseconds(ms)) },
    sessions: {
      ended: async ferret => (await deps.ferretEnded?.(ferret as FerretId)) ?? false,
      all: async () => [...new Set(await ferretsWithRequests(state))],
    },
    values: deps.values,
    redact: deps.redact,
    ...(accounts.logins === undefined ? {} : { logins: accounts.logins }),
    ...(accounts.choice === undefined ? {} : { choice: accounts.choice }),
    ...(accounts.sealed === undefined ? {} : { sealed: accounts.sealed }),
    ...(accounts.rules === undefined ? {} : { rules: accounts.rules }),
    grants: accounts.grants,
    // A terminal's saved-login key names this machine (`program@host`): today's `hostname()`, the kernel's daemon name.
    hostName: deps.hostName ?? ctx.kernel.identity.daemonName,
  });
  // The owner's dismissals of an input card, read from a durable cursor. Drained in a job and on a wake-up, NEVER in
  // `build()`: a dismissal committed while Vault was off is owed, and it ends the request the card was for.
  const answerFeed = new InputAnswerFeed(
    ctx.needs.asks,
    {
      read: async () => {
        const read = await state.read(InputAnswersCursorFile);
        if (!read.ok) throw new Error('the input answers cursor is unreadable');
        return read.value?.cursor;
      },
      write: async cursor => void (await state.write(InputAnswersCursorFile, { format: 1, cursor })),
    },
    async (ferret, ask) => await service.cardDismissed(ferret, ask as AgendaId),
  );
  // The requests are back (restore ran), and the feed may be read: one failed sweep after that never stops it for the whole process.
  let requestsBack = false;
  let restored = false;
  const drainAnswers = async (): Promise<void> => {
    // Reconciliation can publish AsksChanged while history is still rebuilding the producer. Keep the cursor until its requests exist.
    if (!restored) return;
    await answerFeed
      .drain()
      .catch(error => log.warn(`vault could not read the owner's input answers: ${String(error)}`));
  };
  // Every hold comes back before any request does (I82); then the sweep runs on its own interval.
  jobs.add({
    id: 'inputs-restore',
    schedule: { onceAfterStart: true },
    run: async () => {
      await scripts.load();
      await service.restore();
      requestsBack = true;
      // Reconcile durable pending generations and every open actual piece. The producer read never expires or closes a request.
      await agenda.sweep();
      // Expiry runs here, outside every card's queue: a request past its time ends as expired and closes its card and its small
      // agenda through the line. A request that ran out of time between the restore and the sweep is ended by this, not left open.
      await service.sweep();
      restored = true;
      await drainAnswers();
    },
  });
  jobs.add({
    id: 'inputs-sweep',
    schedule: { every: milliseconds(INPUT_REQUEST_SWEEP_MS) },
    after: ['inputs-restore'],
    run: async () => {
      await service.sweep();
      // An end whose one-off pass failed (Asks was down) is retried here, in this process: the agenda is closed by its request's key.
      if (requestsBack) await agenda.sweep();
      restored ||= requestsBack;
      // A dismissal whose wake-up was missed, or whose pass failed, is picked up on the next sweep.
      await drainAnswers();
    },
  });
  return {
    service,
    identities,
    // What Browsers reported of a page, handed to the saved-logins provider if one is bound; a refusal drops the report only.
    noticed: async (report: unknown): Promise<void> =>
      await (typeof report === 'object' && report !== null && 'kind' in report ? undefined : savedLogins())
        ?.noticed?.(report)
        .catch(() => undefined),
    observer,
    scripts,
    grants: accounts.grants,
    routes: inputRequestRoutes(service),
    tools: inputTools(service, phone),
    phone,
    phoneReach: new PhoneApprovalReach(provider, observer, phone),
    holds: new InputHoldsOverService(service, acts),
    drainAnswers,
  };
}

async function ferretsWithRequests(state: InputsContext['kernel']['state']): Promise<readonly string[]> {
  const ferrets: string[] = [];
  for (const name of await state.list(InputRequestFiles)) {
    const read = await state.read(InputRequestFiles, name);
    if (!read.ok || read.value === undefined) throw new Error('input request record cannot be read');
    ferrets.push(read.value.ferret);
  }
  return ferrets;
}
