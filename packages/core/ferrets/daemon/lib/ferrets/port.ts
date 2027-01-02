import { ApiError } from '@ferretry/kernel/contract';
import { err, ok, type Result } from '@ferretry/std';
import {
  LaunchOriginSchema,
  type FerretId,
  FerretIdSchema,
  type FerretsApi,
  type FerretSummary,
  type MoveFailure,
  type StartCall,
  type StartFailure,
  type StartRequest,
} from '../../../contract/index.ts';
import type { CauseActor } from '../../../contract/causes.ts';
import { WARDEN_LABEL } from '../session/peers/warden-lifecycle.ts';
import { endedBetweenTurns, lastResumedAt } from './ended-between-turns.ts';
import { InstallReadings } from './install-readings.ts';
import { readBoundConversation } from './bound-conversation.ts';
import type { FerretsService } from './service.ts';
import { stopOnly } from './stop-only.ts';
import type { StartGate } from './start-gate.ts';

/**
 * One install cache per service, shared by every consumer's port: a consumer's port is built per plugin, but what `discover()`
 * said is one fact of this machine. Held weakly, so it lives exactly as long as the service.
 */
const installReadings = new WeakMap<FerretsService, InstallReadings>();
function readingsOf(service: FerretsService): InstallReadings {
  const held = installReadings.get(service);
  if (held !== undefined) return held;
  const { ports } = service.core;
  const made = new InstallReadings({
    keys: () => ports.harnessKeys(),
    harness: key => ports.harness(key),
    now: () => Date.parse(ports.now()),
    ...(ports.after === undefined ? {} : { after: ports.after.bind(ports) }),
  });
  installReadings.set(service, made);
  return made;
}

/** The plugin that may speak as Ferretry's Warden through this port. */
const WARDEN_PLUGIN = 'warden';
/** The plugin that copies a kept conversation into a harness's pool, so the only one that may ask for it. */
const CONVERSATION_PLUGIN = 'conversation';
const MAILBOX_PLUGIN = 'mailbox';
/** The plugin that decides a login ended, and so the only one that may mark ferrets `login_ended`. */
const LOGINS_PLUGIN = 'logins';
/** The plugin that owns project folders, and so the only one that tells Ferrets a folder moved. */
const PROJECTS_PLUGIN = 'projects';
/** The plugin that owns runtimes, and so the only one that tells Ferrets one was renamed. */
const RUNTIMES_PLUGIN = 'runtimes';

/**
 * Which `systemCallsign` prefix each plugin may draw from, by its manifest id: the Warden's investigators, the Learning
 * miner (`lessons`) and Pack clean-up (`packs`). A pair not here is refused.
 */
const CALLSIGN_PREFIX_OF: Readonly<Record<string, 'warden' | 'learning' | 'pack'>> = {
  warden: 'warden',
  lessons: 'learning',
  packs: 'pack',
};

/** Which plugin may ask for a start `by` a part of Ferretry; `owner` and `ferret` are a consumer acting for its own caller. */
const START_BY_PLUGIN: Readonly<Partial<Record<StartRequest['by'], string>>> = {
  warden: WARDEN_PLUGIN,
  pack: 'packs',
  board: 'board',
  loop: 'loops',
};

/**
 * Who a move may say moved the ferret: `owner`, `warden` (the Warden's alone, checked apart), or `session:` and a ferret
 * id's grammar (`FerretIdSchema`), which is how the route spells a calling ferret.
 */
const SESSION_MOVER = 'session:';
const isMover = (movedBy: unknown): boolean =>
  typeof movedBy === 'string' &&
  (movedBy === 'owner' ||
    movedBy === 'warden' ||
    (movedBy.startsWith(SESSION_MOVER) && FerretIdSchema.safeParse(movedBy.slice(SESSION_MOVER.length)).success));
const NOT_A_MOVER = 'a move names who moved it as owner, session:<ferret id> or warden';

const NO_ORIGIN = 'a launch must say who it is for: its origin is missing or not one of person, daemon or agent';
const NOT_THE_WARDEN = 'only the Warden is recorded as the Warden';
const NOT_THE_WARDEN_JOBS = 'only the Warden reads or stops a ferret’s background jobs';
const NOT_THE_WARDEN_REPLACE = 'only the Warden replaces a live pane';
const NOT_THE_WARDEN_LABEL = 'only the Warden starts a ferret under its own label';
/** A plugin's start never runs code on another computer: only an admitted person's own request (the route) holds the authority for that. */
const NOT_A_PLUGINS_MACHINE_START =
  'a plugin cannot start a ferret on another machine: only a person’s own request can; nothing was started';
const NOT_THE_WARDEN_PARENT = 'only the Warden names a parent in its own tree';

/**
 * Whether a start under `ferret` would put the new ferret in the Warden's tree. It does when the parent's registry
 * label trims to the Warden's, or its summary says it descends from it, or the session documents say so: the same source
 * and rule the start's stamp uses (the registry summary does not carry the stamp). Fails closed: a parent that cannot
 * be read, is unknown, or whose documents cannot be read counts as in the tree.
 */
async function inWardenTree(service: FerretsService, ferret: FerretId): Promise<boolean> {
  const parent = await service.get(ferret).catch(() => undefined);
  if (parent === undefined) return true;
  if (parent.label?.trim() === WARDEN_LABEL || parent.provenance?.wardenLineage === true) return true;
  try {
    return await service.inWardenLineage(ferret);
  } catch {
    return true;
  }
}

const RESERVATIONS_OFF = { code: 'failed', reason: 'this daemon keeps no start reservations' } as const;
/** Who asked, for the reservations: a request id is a namespace per plugin, whatever the plugin passes. */
const principalOf = (consumer: string): string => `plugin:${consumer}`;
const REQUEST_ID_REUSED = 'this request id already started a different ferret';

/**
 * What one plugin holds under `ferrets`: an explicit object naming each member of {@link FerretsApi}, each forwarding
 * only the parameters the port declares, built for that consumer (`perNeeder`) from its manifest id. The id is the
 * kernel's, so what a consumer CLAIMS about who acts is checked against who it is:
 *
 * - `resume` / `move` with `actor: 'warden'` (or a move `movedBy: 'warden'`), and a start `by: 'warden'`, only from the
 *   Warden; a start `by: 'pack'` only from Packs, `by: 'board'` only from Board and `by: 'loop'` only from the loops plugin. Refused with a sentence, nothing
 *   resumed, moved or started.
 * - a consumer's `label` and `parent` are both checked: a start under the Warden's own label (`options.label`), and a
 *   start whose `parent` is in the Warden's tree (a parent in it gives the new ferret its lineage and so its label),
 *   only from the Warden. Any other parent is admitted: a lead starts its helpers through the port (parity J-0057).
 *   A parent is in the Warden's tree when its registry label trims to the Warden's label, or the session documents
 *   say so (`FerretSessionPort.inWardenLineage`, the same source and rule the start's stamp uses); a parent that cannot
 *   be read, or whose documents cannot, is refused (fail closed), and nothing is started. With the session port
 *   unbound no stamp is written, so the label check is all there is to make.
 *   Every start the port lets through for a consumer other than the Warden is handed to the service as admitted outside
 *   the Warden's tree, and the spawn stamp refuses it if lineage resolves true after all (the checks here and the stamp
 *   read the ancestry separately).
 * - a move's `movedBy` is `owner`, `warden` (the Warden's alone) or `session:<ferret id>`; any other spelling is refused
 *   with a fixed sentence, nothing moved.
 * - `systemCallsign` draws only the prefix of the consumer's own kind (`ApiError` 403 otherwise, in a sentence that does
 *   not quote the prefix asked for).
 *
 * `start` and `move` read the caller's request once and forward a rebuilt copy, never the caller's own object.
 *
 * Whatever else the service has — a stop's end `cause`, a move's `target`, a route's
 * `confirmRestore`, `revokeToken`, `rename`, the launch and its tokens — is for this plugin's own callers and is not
 * reachable here at runtime, not just refused by the types. `resume` forwards only `automatic`, an `actor` of
 * `warden` (the Warden's alone) or `peer` (attribution only), `decided`, `onCarried` and the Warden's alone
 * `replaceLiveTerminal`. `markStalled` is the Warden's alone. `effectiveLimits` is served: it
 * answers `limits.yaml` as in effect, read fresh on every call.
 */
export function ferretsPort(service: FerretsService, consumer: string, gate?: StartGate): FerretsApi {
  const principal = principalOf(consumer);
  const warden = consumer === WARDEN_PLUGIN;
  const refused = (reason: string): Result<never, { readonly code: 'refused'; readonly reason: string }> =>
    err({ code: 'refused', reason });
  return {
    effectiveLimits: () => service.effectiveLimits(),
    get: ferret => service.get(ferret),
    launchFacts: ferret => service.launchFacts(ferret),
    boundConversation: ferret => readBoundConversation(service.core, ferret),
    resolve: reference => service.resolve(reference),
    list: filter => service.list(filter),
    rosterComplete: () => service.rosterComplete(),
    launchDrift: ferret => service.launchDrift(ferret),
    mayTouch: (caller, target) => service.mayTouch(caller, target),
    children: ferret => service.children(ferret),
    harnesses: () => service.harnesses(),
    harnessFacts: key => service.harnessFacts(key),
    harnessRuntime: key => service.harnessRuntime(key),
    harnessInstall: key => {
      const harness = service.core.ports.harness(key);
      if (harness === undefined) return undefined;
      const install = readingsOf(service).read(key);
      return { accepts: [...harness.accepts], ...(install === undefined ? {} : { install }) };
    },
    rereadHarnessInstall: async key => await readingsOf(service).reread(key),
    importConversation: async (harness, input) => {
      if (consumer !== CONVERSATION_PLUGIN)
        throw new ApiError(403, 'only the Conversation plugin copies a conversation into a harness pool', 'forbidden');
      // Read once into a fresh object: only the two names the copy is made of reach the harness.
      const { id, source } = input;
      return await service.importConversation(harness, { id, source });
    },
    historySources: async () => await service.historySources(),
    start: async (asked, askedOrigin, askedCall?: StartCall): Promise<Result<FerretId, StartFailure>> => {
      // Fail closed: a launch whose origin was not stated (a plugin's cast) is refused, never taken as a person's. The
      // origin is read ONCE into a fresh object, as the request is.
      const stated = LaunchOriginSchema.safeParse(askedOrigin);
      if (!stated.success) return refused(NO_ORIGIN);
      const origin = stated.data;
      // Read every member once into a fresh object: the checks and the service see the same values, so a getter cannot
      // answer one thing to the check and another to the service.
      // `options` is read ONCE into a local, and the copy is built from that local alone.
      const { options, ...rest } = asked;
      const request: StartRequest = {
        ...rest,
        ...(options === undefined ? {} : { options: { ...options } }),
      };
      if (request.machine !== undefined) return refused(NOT_A_PLUGINS_MACHINE_START);
      const owner = START_BY_PLUGIN[request.by];
      if (owner !== undefined && owner !== consumer)
        return refused(
          `only ${owner === WARDEN_PLUGIN ? 'the Warden' : `the ${owner} plugin`} starts a ferret as ${request.by}`,
        );
      // The Warden's own label marks the Warden's tree (supervision skips it, Packs exempts it from the helper limits,
      // lineage marks it): only the Warden starts under it, the same rule the route applies.
      if (request.options?.label?.trim() === WARDEN_LABEL && !warden) return refused(NOT_THE_WARDEN_LABEL);
      // A parent in the Warden's tree gives the new ferret the Warden's lineage, and so its label: only the Warden
      // names one through the port. Any other parent is admitted (a lead starts its helpers). A parent that cannot be
      // read is refused, never assumed ordinary.
      if (request.parent !== undefined && !warden && (await inWardenTree(service, request.parent)))
        return refused(NOT_THE_WARDEN_PARENT);
      // Every start admitted here for a consumer other than the Warden is told to the service as outside the Warden's
      // tree, so the spawn stamp refuses if lineage resolves true after all (the checks above and the stamp read the
      // ancestry separately, and a resume of the parent can strengthen its stamp in between).
      const admission = warden ? undefined : { notInWardenTree: true as const };
      if (askedCall === undefined) return await service.start(request, origin, admission);
      // Read once, as the request is. With a request id the start is RESERVED, one at a time per id, and a replay adopts.
      const { requestId, digest } = askedCall;
      if (gate === undefined) return err(RESERVATIONS_OFF);
      const gated = await gate.start(
        request,
        origin,
        { principal, requestId, ...(digest === undefined ? {} : { digest }) },
        admission,
      );
      if (gated.ok) return ok(gated.value.ferret);
      return err(gated.error.code === 'digest-mismatch' ? { code: 'refused', reason: REQUEST_ID_REUSED } : gated.error);
    },
    reserve: async (requestId, digest) =>
      gate === undefined ? err(RESERVATIONS_OFF) : await gate.reserve(principal, requestId, digest),
    reservationOf: async requestId => {
      if (gate === undefined) throw new Error(RESERVATIONS_OFF.reason);
      return await gate.reservationOf(principal, requestId);
    },
    reservationsWith: async prefix => {
      if (gate === undefined) throw new Error(RESERVATIONS_OFF.reason);
      return await gate.reservationsWith(principal, prefix);
    },
    // Who stops is the consumer's own id, never what it claims: only a person's stop is the owner's, so a plugin's never
    // sticks as one.
    stop: async (ferret, how, reason, only) => {
      const by: CauseActor = warden ? { kind: 'warden' } : { kind: 'plugin', id: consumer };
      // The 4th argument used to be an end cause a plugin could not stamp, and was ignored. It is now `only`: an object that
      // does not NAME a launch is that old argument and is still ignored; one that names a launch is read strictly (a bad
      // `confirm` is refused, never turned into an unconditional stop).
      const asked: unknown = only;
      const named = typeof asked === 'object' && asked !== null && 'launch' in asked;
      if (!named) return await service.stop(ferret, how, reason, { kind: 'stopped' }, by);
      const { launch, confirm } = asked as { launch?: unknown; confirm?: unknown };
      if (typeof launch !== 'string' || launch === '' || (confirm !== undefined && typeof confirm !== 'function'))
        throw new ApiError(
          400,
          'a conditional stop names a launch and, optionally, a confirm function',
          'invalid_request',
        );
      return await stopOnly(service, ferret, how, reason, by, {
        launch,
        ...(confirm === undefined ? {} : { confirm: confirm as () => Promise<boolean> }),
      });
    },
    resume: async (ferret, message, options) => {
      // Read once, as the rest of the options are: the check and the forward see the same origin.
      const stated = LaunchOriginSchema.safeParse(options.origin);
      if (!stated.success) return refused(NO_ORIGIN);
      const origin = stated.data;
      // Read once: the check and the forward see the same value. `'warden'` is the Warden's alone; `'peer'` is
      // caller-stated attribution (it changes no policy), so any consumer may say it.
      const actor = options.actor;
      if (actor === 'warden' && !warden) return refused(NOT_THE_WARDEN);
      // Stopping a live pane is the Warden's remedy alone; `false` asks for nothing, so it is not forwarded.
      const replaceLive = options.replaceLiveTerminal === true;
      if (replaceLive && !warden) return refused(NOT_THE_WARDEN_REPLACE);
      // Who the revive's cause names is decided HERE, from the consumer: the origin and the actor a plugin states are what it
      // says it acts for, so neither can make it the owner. The Warden is the Warden; only the Mailbox carries a person's own
      // words, and a queued delivery is not that person's act of the moment; every other consumer is itself.
      const causeActor: CauseActor = warden
        ? { kind: 'warden' }
        : consumer === MAILBOX_PLUGIN && origin.kind === 'person' && options.queued !== true
          ? { kind: 'owner' }
          : { kind: 'plugin', id: consumer };
      // Only what the port declares: automated recovery, the turn author's attribution, who must be told what the
      // resume decided, and who must be told what it typed for the message.
      const forwarded = {
        origin,
        causeActor,
        ...(replaceLive ? { replaceLiveTerminal: true } : {}),
        ...(options.automatic === true ? { automatic: true } : {}),
        ...(actor === 'warden' || actor === 'peer' ? { actor } : {}),
        ...(options.decided === undefined ? {} : { decided: options.decided }),
        ...(options.onCarried === undefined ? {} : { onCarried: options.onCarried }),
      };
      return await service.resume(ferret, message, forwarded);
    },
    attach: async (ferret, handle, askedOrigin) => {
      // Fail closed, as start and resume do: an attach whose origin was not stated is refused.
      const stated = LaunchOriginSchema.safeParse(askedOrigin);
      if (!stated.success) return refused(NO_ORIGIN);
      return await service.attach(ferret, handle, stated.data);
    },
    handle: ferret => service.handle(ferret),
    exclusive: async (ferret, work) => {
      if (consumer !== MAILBOX_PLUGIN)
        throw new ApiError(403, "only the Mailbox runs work on a ferret's mutation queue", 'forbidden');
      return await service.exclusive(ferret, work);
    },
    markStalled: async (ferret, stalled) => {
      if (!warden) throw new ApiError(403, 'only the Warden marks a ferret stalled', 'forbidden');
      return await service.markStalled(ferret, stalled);
    },
    // Logins' alone: every live ferret on the login is marked `login_ended` (or put back), keyed by login id + sign-in number.
    markLoginEnded: async (loginId, signIn, reason) => {
      if (consumer !== LOGINS_PLUGIN) throw new ApiError(403, 'only Logins marks a login ended', 'forbidden');
      await service.loginEnded.markLoginEnded(loginId, signIn, reason);
    },
    markLoginRestored: async (loginId, signIn) => {
      if (consumer !== LOGINS_PLUGIN) throw new ApiError(403, 'only Logins marks a login restored', 'forbidden');
      await service.loginEnded.markLoginRestored(loginId, signIn);
    },
    workFolder: ferret => service.workFolder(ferret),
    workBranch: ferret => service.workBranch(ferret),
    causes: async ferret => (await service.core.ports.causes?.inspect(ferret)) ?? { kind: 'unavailable' },
    bootId: async () => await service.core.ports.causes?.bootId(),
    endedBetweenTurns: async ferret => await endedBetweenTurns(service.core, ferret),
    lastResumedAt: async ferret => await lastResumedAt(service.core, ferret),
    sitrep: ferret => service.sitrep(ferret),
    summary: ferret => service.summary(ferret),
    managedWorktrees: () => service.managedWorktrees(),
    relocateWorktrees: async (from, to) => {
      if (consumer !== PROJECTS_PLUGIN)
        throw new ApiError(403, 'only Projects relocates worktree records', 'forbidden');
      await service.relocateWorktrees(from, to);
    },
    systemCallsign: async prefix => {
      if (CALLSIGN_PREFIX_OF[consumer] !== prefix)
        // A fixed sentence: the prefix is the caller's own text and is never quoted back.
        throw new ApiError(403, `the ${consumer} plugin may not draw that kind of callsign`, 'forbidden');
      return await service.systemCallsign(prefix);
    },
    agentControl: ferret => service.agentControl(ferret),
    turnUsage: (ferret, since) => service.turnUsage(ferret, since),
    harness: (ferret, caller) => service.harness(ferret, caller),
    reading: (ferret, caller) => service.reading(ferret, caller),
    turns: (ferret, caller) => service.turns(ferret, caller),
    prompt: (ferret, caller) => service.prompt(ferret, caller),
    compactAt: (ferret, caller) => service.compactAt(ferret, caller),
    setCompactAt: (ferret, value, caller) => service.setCompactAt(ferret, value, caller),
    lastSnapshot: (ferret, caller) => service.lastSnapshot(ferret, caller),
    runtimeRecords: () => service.runtimeRecords(),
    adoptTitle: (ferret, title) => service.adoptTitle(ferret, title),
    repointRuntime: async rename => {
      // Rewrites ferrets' records: Runtimes' alone, as the rename it is told of is its own.
      if (consumer !== RUNTIMES_PLUGIN)
        throw new ApiError(403, 'only the Runtimes plugin re-points ferrets after a runtime rename', 'forbidden');
      // Read once into a fresh object: only the four names the rename is made of reach the service.
      const { from, to, fromWrapper, toWrapper } = rename;
      return await service.repointRuntime({ from, to, fromWrapper, toWrapper });
    },
    moveKeep: async ferret => await service.core.ports.moveKeep?.(ferret),
    // The Warden's alone: stopping a process is not a thing a plugin may ask of a ferret it does not own.
    backgroundJobs: async ferret => {
      if (!warden) throw new ApiError(403, NOT_THE_WARDEN_JOBS, 'forbidden');
      const read = service.core.ports.agentJobs;
      if (read === undefined) throw new ApiError(503, 'the moves are not running', 'plugin_unavailable');
      return await read.blocking(ferret);
    },
    moveRefusal: async (ferret, runtime, keep) => {
      if (!warden) throw new ApiError(403, NOT_THE_WARDEN_JOBS, 'forbidden');
      const moves = service.core.ports.agentJobs;
      if (moves === undefined) throw new ApiError(503, 'the moves are not running', 'plugin_unavailable');
      return await moves.refusal(ferret, runtime, keep);
    },
    stopBackgroundJobs: async (ferret, stillMay) => {
      if (!warden) throw new ApiError(403, NOT_THE_WARDEN_JOBS, 'forbidden');
      const jobs = service.core.ports.agentJobs;
      if (jobs === undefined) throw new ApiError(503, 'the moves are not running', 'plugin_unavailable');
      return await jobs.stop(ferret, stillMay);
    },
    move: async (ferret, runtime, asked, caller): Promise<Result<FerretSummary, MoveFailure>> => {
      const options = { ...asked };
      const stated = LaunchOriginSchema.safeParse(options.origin);
      if (!stated.success) return refused(NO_ORIGIN);
      if ((options.actor === 'warden' || options.movedBy === 'warden') && !warden) return refused(NOT_THE_WARDEN);
      // `movedBy` is journalled as the history's account of who moved the ferret, so it is one of the three spellings
      // the journal reads, never free text ('Warden', 'warden ', 'session:<anything>').
      if (options.movedBy !== undefined && !isMover(options.movedBy)) return refused(NOT_A_MOVER);
      return await service.move(ferret, runtime, { ...options, origin: stated.data }, caller);
    },
  };
}
