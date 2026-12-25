import type { ClearJob, ClearOutcome, InputRaise, InputTarget, InputTargetFacts } from '../../../../contract/index.ts';
import type {
  AccountId,
  AccountKey,
  AccountList,
  CopyMeta,
  LoginFieldRole,
  SignInId,
} from '../../../../daemon/lib/inputs/borrowed.ts';
import {
  type GrantReservation,
  type ScriptedOriginsView,
  type SignInGrant,
  SignInGrantLedger,
  type SignInGrantSource,
} from '../../../../daemon/lib/inputs/borrowed-grants.ts';
import { EphemeralValues } from '../../../../daemon/lib/inputs/ephemeral-values.ts';
import type {
  InputAuditEntry,
  InputCaller,
  InputCard,
  InputChoicePort,
  InputLoginPort,
  InputStoreAuditEntry,
  ObserveResult,
  TypeOptions,
  TypeResult,
} from '../../../../daemon/lib/inputs/ports.ts';
import { InputRequestService, type InputRequestServiceDependencies } from '../../../../daemon/lib/inputs/service.ts';
import type { AgendaId, InputDeliverBody, InputEvent, InputRequest } from '../../../../daemon/lib/inputs/wire.ts';
import { account, grant, KEY, NOW, SESSION, SIGN_IN, site, terminal } from './grant-fixtures.ts';

/**
 * THE INPUT REQUEST SERVICE WITH EVERY SEAM A TEST MAY NEED, over fakes that record what crosses them: the page or the
 * terminal it types into, the agenda, the journal, the audit, the secure copies, the paste rules, the grants (over the
 * real ledger), the saved logins and the login observer. One owner, one session, a clock the test moves.
 */

export const OWNER: InputCaller = { kind: 'owner', actor: { kind: 'host' }, carrier: 'loopback' };
export const AGENT: InputCaller = { kind: 'agent', sessionId: SESSION };

export const PASSWORD = 'hunter2-UNIQUE-pw';
export const USERNAME = 'kirinnee';
export const COPY_VALUE = 'vcp_PASTE-NEVER-LEAKS-41f2';

/** A page login: a username box and a password box, as the ferret raises them. */
export const PAGE_LOGIN: InputRaise = {
  target: { kind: 'page', key: 'app' },
  prompt: 'GitHub login for the deploy console',
  fields: [
    { id: 'user', label: 'Username', sensitivity: 'plain', element: { kind: 'selector', selector: '#login_field' } },
    { id: 'pass', label: 'Password', sensitivity: 'secret', element: { kind: 'selector', selector: '#password' } },
  ],
  submit: 'offer-owner',
};

/** A sudo prompt in a terminal. */
export const SUDO_RAISE: InputRaise = {
  target: { kind: 'terminal', key: 'dev' },
  prompt: 'sudo wants your password',
  sensitivity: 'secret',
  submit: 'owner-default',
};

/** A paste of the secure copy `vercel` into a terminal. */
export const PASTE_RAISE: InputRaise = {
  target: { kind: 'terminal', key: 'dev' },
  prompt: 'the new Vercel token for production',
  sensitivity: 'plain',
  submit: 'owner-default',
  source: { kind: 'sealed', name: 'vercel' },
};

export const copyMeta = (over: Partial<CopyMeta> = {}): CopyMeta => ({
  handle: 'sealed:vercel',
  name: 'vercel',
  from: { kind: 'command', program: 'vercel', path: '/usr/bin/vercel' },
  length: COPY_VALUE.length,
  lines: 1,
  capturedAt: '2026-11-01T11:00:00.000Z',
  expiresAt: '2026-11-01T13:00:00.000Z',
  state: 'live',
  exposure: { transcript: 'clean' },
  uses: 0,
  ...over,
});

export interface WorldOptions {
  /** What the target shows; the default is a sudo prompt. A function is asked at every look. */
  readonly facts?: InputTargetFacts | ((target: InputTarget) => InputTargetFacts);
  readonly observe?: () => ObserveResult;
  /** The browser says the page has no shared profile (a secure ferret's throwaway page): `noSavedSignIns` on every look. */
  readonly noSavedSignIns?: boolean;
  /** The target's second look (`refind`); absent, the target has none (a look again returns the first look). */
  readonly refind?: () => ObserveResult;
  readonly accounts?: Pick<AccountList, 'accounts' | 'signIns'>;
  /** The grants the source reports; read at every call, so a test may change them mid-flight. */
  readonly grants?: SignInGrant[];
  readonly grantsEnabled?: boolean;
  /** A grant source of the test's own (the production hook adapter over a provider); wins over `grants`. */
  readonly grantPort?: SignInGrantSource;
  /** Where page scripts ran as Browsers told the Vault (`MachineScripts`), which a rule's fill is held to as well. */
  readonly scripts?: { scriptedOrigins(): ScriptedOriginsView };
  /** Whether the ferret ran a page script / acted since (the login observer's `tainted`); never by default. */
  readonly tainted?: boolean;
  /** What the login observer says of the card's page (`pageSteer`): the ferret acted or scripted, or nothing. Absent: it cannot be asked. */
  readonly pageSteer?: (since: number) => 'scripted' | 'acted' | undefined;
  readonly history?: readonly InputEvent[];
  readonly sessions?: readonly string[];
  readonly withObserver?: boolean;
  /** The observer the service is built with, in place of the recording fake (the production `HeardActs.view`). */
  readonly observerPort?: NonNullable<InputRequestServiceDependencies['observer']>;
  readonly withSealed?: boolean;
  readonly withRules?: boolean;
  readonly withLogins?: boolean;
  /** The saved-login port itself (the production adapter over a fake provider), in place of the recording fake. */
  readonly loginPort?: InputLoginPort;
  /** Who is asking, for the order of a sign-in card (the production adapter over a fake provider). */
  readonly choicePort?: InputChoicePort;
  readonly clear?: boolean;
  /** The ferret works by itself (Asks' one rule): who it is, from what the program holds. Absent: the owner's own ferret. */
  readonly byItself?: { readonly name?: string; readonly job?: string };
  /** Who works by itself, asked of the program itself (`byItselfOf` over a real Asks): wins over `byItself`. */
  readonly byItselfFrom?: (sessionId: string) => Promise<{ readonly name?: string; readonly job?: string } | undefined>;
  /** What the recording agenda forwards to when the owner is really needed (the production adapter's `reachOwner` over a real Asks). */
  reachOwner?: (sessionId: string, card: InputCard, id: AgendaId, standsMs?: number) => Promise<void>;
  /** What the recording agenda forwards to when a card of a ferret by itself runs out unanswered (the production adapter's `expired`). */
  expired?: (sessionId: string, card: InputCard, id: AgendaId) => Promise<void>;
  /** Ferrets' callsigns, for the lead named on a helper's card. */
  readonly names?: Readonly<Record<string, string>>;
  /** The owner hand-over the recording agenda forwards to (the production adapter over a fake Asks). */
  handOver?: (sessionId: string, key: string, line: string) => Promise<void>;
  /** A real notifier the recording one forwards every tell to (the production adapter over a fake Asks that dedups by send id). */
  notifier?: InputRequestServiceDependencies['notifier'];
  /** The production routing instead of the recording fake: every request goes to this target (a real router over a real store). */
  readonly route?: InputRequestServiceDependencies['target'];
}

/** The service and everything it recorded. */
export function world(options: WorldOptions = {}) {
  const clock = { ms: NOW };
  const clockPort = { now: () => clock.ms };
  const values = new EphemeralValues(clockPort);
  const state = {
    facts: options.facts ?? terminalSudo(),
    observe: options.observe,
    typed: 'typed' as TypeResult,
    typedQueue: [] as TypeResult[],
    clearOutcome: 'moved' as ClearOutcome,
    tainted: options.tainted ?? false,
    codeProgram: false,
    listingFails: false,
    fillFails: undefined as Error | undefined,
    /** Runs inside the target's turn after its takeover/copy check and before it installs the protection (fix2, R3). */
    onBeforeProtect: undefined as (() => void) | undefined,
    fillValue: undefined as ((role: LoginFieldRole) => string) | undefined,
    saveFails: undefined as Error | undefined,
    verify: { ok: true } as { ok: true } | { ok: false; reason?: string },
    holds: true,
    /** Answers of the next calls to the grant's last check, in order; then `holds`. */
    holdsSeq: [] as boolean[],
    keyOfFails: false,
    ruleId: undefined as string | undefined,
    /** What the secure copy's takeover check says of the target now: a sentence while a person holds the page. */
    pasteRefusal: undefined as string | undefined,
    /** Answers of the next takeover checks, in order (undefined = free); then `pasteRefusal`. */
    pasteRefusals: [] as (string | undefined)[],
    /** What the sealed paste's protection says when the target asks it inside its own turn: a sentence refuses (nothing is typed). */
    protectRefusal: undefined as string | undefined,
    /** What the target reports to the protection as the document/frame origins it is about to write into. */
    protectOrigins: ['https://form.example.test'] as readonly string[],
    /** What the secret store says when it could not set the new secret's host limit: a sentence, and nothing is written. */
    limitRefusal: undefined as string | undefined,
    /** Runs while the write waits its turn in the target's own queue, before the target's takeover check. */
    onQueue: undefined as (() => void) | undefined,
    /** Runs while the attempt is journalled as delivering, before the target's turn (fix2, R4). */
    onDelivering: undefined as (() => void) | undefined,
    journalFails: false,
    agendaFails: false,
    sessionEnded: false,
    /** Runs inside the target's write, before it answers: a line revoked while the write waited its turn. */
    onType: undefined as (() => void) | undefined,
    /** What the observer says of a code Ferretry made: it went through, did not, could not be told, or the look failed. */
    codeWorked: undefined as boolean | undefined | Error,
    /** Held until the test lets go: the observer's look at a code takes as long as the test says. */
    codeGate: undefined as Promise<void> | undefined,
    /** The picture a page answers with (none by default) and the document it shows now. */
    shot: undefined as { pngBase64: string; clip: { x: number; y: number; w: number; h: number } } | undefined,
    document: undefined as string | undefined,
    /** Who the page is signing in, as the ferret typed it. */
    typedUsername: undefined as string | undefined,
    observerFails: false,
    /** Runs when the owner says yes to a form's picture and the observer keeps the form as seen (W1-12c). */
    onShown: undefined as (() => void) | undefined,
    /** Asked inside the agenda's raise, before it answers: what the card is while it is being raised. */
    onAgendaRaise: undefined as ((card: InputCard) => void) | undefined,
  };
  const writes: {
    values: string[];
    submit: boolean;
    options: TypeOptions | undefined;
    protectedBefore?: number;
    target?: InputTarget;
  }[] = [];
  const cleared: ClearJob[] = [];
  const cards: InputCard[] = [];
  const closed: string[] = [];
  const notes: string[] = [];
  /** Every time the agenda was told the owner is really needed for a card (the port then decides who works by itself). */
  const reached: { session: string; id: string; ask: string; prompt: string; askedBy?: string | undefined }[] = [];
  const expiredCards: { session: string; id: string; ask: string }[] = [];
  const events: InputEvent[] = [];
  const audits: InputAuditEntry[] = [];
  const stores: InputStoreAuditEntry[] = [];
  const told: string[] = [];
  /** The follow-up each tell carried (its own send id on the real notifier), in step with `told`. */
  const toldAs: (string | undefined)[] = [];
  const handOvers: { key: string; line: string }[] = [];
  const delivered: unknown[] = [];
  const rebuzzed: string[] = [];
  const codesChecked: unknown[] = [];
  const shownLog: { signIn: string; matchKey: string | undefined }[] = [];
  const saves: unknown[] = [];
  const fills: { id: string; role: LoginFieldRole; factor?: string }[] = [];
  const timers: { ms: number; fire: () => void }[] = [];
  const used: { copy: string; target?: unknown }[] = [];
  const protects: { copy: string; target: unknown; where: unknown; capturedAt?: string }[] = [];
  const ruleLog: { reserved: unknown[][]; released: string[]; spent: string[] } = {
    reserved: [],
    released: [],
    spent: [],
  };
  const grantLog: { used: string[]; stopped: { id: string; because: string }[]; reservations: GrantReservation[] } = {
    used: [],
    stopped: [],
    reservations: [],
  };
  const copies = new Map<string, { meta: CopyMeta; value: string }>();
  let card = 1;
  let id = 1;
  const grants = options.grants ?? [];
  const ledger = new SignInGrantLedger();

  const grantSource: SignInGrantSource = {
    enabled: () => options.grantsEnabled ?? true,
    of: () => grants,
    keyOf: async (_accountId: AccountId): Promise<AccountKey | undefined> => {
      if (state.keyOfFails) throw new Error('the account keys cannot be read');
      return KEY;
    },
    ledger,
    used: (each, _at, sessionId) => void grantLog.used.push(`${each.id}@${sessionId}`),
    stopped: async (each, because) => void grantLog.stopped.push({ id: each.id, because }),
    verify: async () => state.verify as never,
    holds: () => (state.holdsSeq.length > 0 ? (state.holdsSeq.shift() as boolean) : state.holds),
    projectOf: async () => 'ferretry',
    scriptedOrigins: () => ({ hosts: new Map() }),
  };

  const logins: InputLoginPort = {
    listing: async () => {
      if (state.listingFails) throw new Error('the store could not be read');
      return options.accounts ?? { accounts: [account()], signIns: [site()] };
    },
    fill: async (entry, role, _now, fillOptions) => {
      fills.push({ id: entry, role, ...(fillOptions?.factor === undefined ? {} : { factor: fillOptions.factor }) });
      if (state.fillFails !== undefined) throw state.fillFails;
      return state.fillValue?.(role) ?? (role === 'username' ? USERNAME : role === 'totp' ? '123456' : PASSWORD);
    },
    save: async (...args) => {
      saves.push(args);
      if (state.saveFails !== undefined) throw state.saveFails;
    },
  };

  const target: InputRequestServiceDependencies['target'] = {
    observe: async (_session, observed) => {
      if (state.observe !== undefined) return state.observe();
      const facts = typeof state.facts === 'function' ? state.facts(observed) : state.facts;
      return {
        ok: true,
        facts,
        names: facts.kind === 'page' ? ['page-1'] : ['dev'],
        ...(state.codeProgram ? { codeProgram: true as const } : {}),
        ...(options.noSavedSignIns === true ? { noSavedSignIns: true as const } : {}),
      };
    },
    shoot: async () => state.shot,
    ...(options.refind === undefined ? {} : { refind: async () => (options.refind as () => ObserveResult)() }),
    document: async () => state.document,
    type: async (_session, typedTarget, typedValues, submit, _expected, typeOptions) => {
      state.onQueue?.();
      // The target's own turn: a takeover that landed since the last look types nothing (secure-clip-1 fix1, P1-1).
      if ((await typeOptions?.refuse?.()) !== undefined) return 'guard_refused';
      state.onBeforeProtect?.();
      if (state.limitRefusal !== undefined) {
        typeOptions?.notSaved?.(state.limitRefusal);
        // The target's post-write look at the copy: one that ended during the limit write is seen here.
        await typeOptions?.refuse?.();
        return 'guard_refused';
      }
      // A sealed paste's protection is installed here, in the target's own turn, before the write (a throw types nothing).
      typeOptions?.protect?.({ origins: state.protectOrigins });
      writes.push({
        values: typedValues.map(each => each.text),
        submit,
        target: typedTarget,
        options: typeOptions,
        protectedBefore: protects.length,
      });
      state.onType?.();
      if (typeOptions?.armClear === 'try') typeOptions.armed?.(true);
      return state.typedQueue.shift() ?? state.typed;
    },
    ...(options.clear === false
      ? {}
      : {
          clear: async (_session: string, _target: unknown, job: ClearJob) => {
            cleared.push(job);
            return state.clearOutcome;
          },
        }),
  };

  const service = new InputRequestService({
    target: options.route ?? target,
    agenda: {
      raise: async (_session, raised) => {
        if (state.agendaFails) return { ok: false, message: 'the agenda is full' };
        state.onAgendaRaise?.(raised);
        cards.push(raised);
        return { ok: true, id: `A${card++}` as AgendaId };
      },
      close: async (_session, closedId, note) => void closed.push(`${closedId}: ${note}`),
      promptOf: async () => 'GitHub login for the deploy console',
      note: async (_session, _id, _card, line) => void notes.push(line),
      expired: async (session, expiredCard, id) => {
        expiredCards.push({ session, id, ask: expiredCard.ask });
        await options.expired?.(session, expiredCard, id);
      },
      reachOwner: async (session, reachedCard, id, standsMs) => {
        reached.push({ session, id, ask: reachedCard.ask, prompt: reachedCard.prompt, askedBy: reachedCard.askedBy });
        await options.reachOwner?.(session, reachedCard, id, standsMs);
      },
      handOver: async (session, key, line) => {
        handOvers.push({ key, line });
        await options.handOver?.(session, key, line);
      },
    },
    ...(options.byItselfFrom !== undefined
      ? { byItself: options.byItselfFrom }
      : options.byItself === undefined
        ? {}
        : { byItself: async () => options.byItself }),
    ...(options.names === undefined ? {} : { nameOf: async (id: string) => options.names?.[id] }),
    notifier: {
      tell: async (_session, _agenda, message, followUp) => {
        told.push(message);
        toldAs.push(followUp);
        await options.notifier?.tell(_session, _agenda, message, followUp);
      },
    },
    journal: {
      publish: async (_session, event) => {
        if (state.journalFails) throw new Error('the journal is not writable');
        events.push(event);
        if (event.state === 'delivering') state.onDelivering?.();
      },
      history: async () => options.history ?? [],
    },
    identities: { at: () => state.typedUsername },
    audit: {
      record: async entry => void audits.push(entry),
      saved: async () => undefined,
      stored: async entry => void stores.push(entry),
    },
    clock: clockPort,
    ids: { requestId: () => (id++).toString(16).padStart(32, '0') },
    timers: {
      after: async ms =>
        await new Promise<void>(resolve => {
          timers.push({ ms, fire: resolve });
        }),
    },
    sessions: {
      ended: async candidate => state.sessionEnded || !(options.sessions ?? [SESSION]).includes(candidate),
      all: async () => options.sessions ?? [SESSION],
    },
    values,
    redact: async text => values.scrubAll(text),
    hostName: 'kirin-box',
    ...(options.scripts === undefined ? {} : { scripts: options.scripts }),
    ...((options.withLogins ?? true) ? { logins: options.loginPort ?? logins } : {}),
    ...(options.choicePort === undefined ? {} : { choice: options.choicePort }),
    ...(options.grantPort === undefined
      ? options.grants === undefined
        ? {}
        : { grants: grantSource }
      : { grants: options.grantPort }),
    ...(options.withSealed === true
      ? {
          sealed: {
            describe: (_session: string, name: string) => copies.get(name)?.meta,
            open: (_session: string, name: string, pinned?: string) => {
              const found = copies.get(name);
              return found !== undefined && (pinned === undefined || pinned === found.meta.capturedAt)
                ? found.value
                : undefined;
            },
            used: (_session: string, name: string, target?: unknown) => void used.push({ copy: name, target }),
            protect: (_session: string, name: string, target: unknown, where: unknown, pinned?: string) => {
              if (state.protectRefusal !== undefined) throw new Error(state.protectRefusal);
              protects.push({ copy: name, target, where, ...(pinned === undefined ? {} : { capturedAt: pinned }) });
            },
            refusal: async () => (state.pasteRefusals.length > 0 ? state.pasteRefusals.shift() : state.pasteRefusal),
          },
        }
      : {}),
    ...(options.withRules === true
      ? {
          rules: {
            reserve: (...args: unknown[]) => {
              ruleLog.reserved.push(args);
              return state.ruleId;
            },
            release: (ruleId: string) => void ruleLog.released.push(ruleId),
            spent: (ruleId: string) => void ruleLog.spent.push(ruleId),
          },
        }
      : {}),
    ...(options.observerPort !== undefined
      ? { observer: options.observerPort }
      : options.withObserver === false
        ? {}
        : {
            observer: {
              delivered: async (delivery: unknown) => {
                if (state.observerFails) throw new Error('the observer fell over');
                delivered.push(delivery);
              },
              tainted: () => state.tainted,
              // Absent unless a test gives one (or says whether the ferret acted): an observer that cannot be asked is
              // read as the ferret having moved the page.
              ...(options.pageSteer === undefined && options.tainted === undefined
                ? {}
                : {
                    pageSteer: (_session: string, _page: unknown, since: number) =>
                      options.pageSteer === undefined
                        ? state.tainted
                          ? ('acted' as const)
                          : undefined
                        : options.pageSteer(since),
                  }),
              shown: async (signIn: string, _facts: unknown, matchKey: string | undefined) => {
                shownLog.push({ signIn, matchKey });
                state.onShown?.();
              },
              codeTyped: async (typed: unknown) => {
                codesChecked.push(typed);
                await state.codeGate;
                if (state.codeWorked instanceof Error) throw state.codeWorked;
                return state.codeWorked;
              },
            },
          }),
    rebuzz: async sessionId => void rebuzzed.push(sessionId),
  });

  const pending = async (): Promise<InputRequest> => {
    const [request] = await service.list(OWNER, SESSION);
    if (request === undefined) throw new Error('no pending request');
    return request;
  };
  const send = (request: InputRequest, over: Partial<InputDeliverBody> = {}): InputDeliverBody => ({
    deliveryId: crypto.randomUUID(),
    observedDigest: request.observedDigest ?? '',
    submit: true,
    ...over,
  });

  return {
    service,
    state,
    clock,
    writes,
    cleared,
    cards,
    closed,
    notes,
    reached,
    expiredCards,
    events,
    audits,
    stores,
    told,
    toldAs,
    handOvers,
    delivered,
    rebuzzed,
    codesChecked,
    shownLog,
    saves,
    fills,
    timers,
    used,
    protects,
    ruleLog,
    grantLog,
    copies,
    ledger,
    grantSource,
    values,
    pending,
    send,
    /** Live copy `vercel` in the session. */
    copy: (over: Partial<CopyMeta> = {}, value = COPY_VALUE) => {
      const meta = copyMeta(over);
      copies.set(meta.name, { meta, value });
      return meta;
    },
  };
}

const terminalSudo = (): InputTargetFacts => terminal();

/** A sign-in grant for the page login above: a standing rule in force that covers username and password. */
export const ruleLine = (over: Partial<SignInGrant> = {}): SignInGrant =>
  grant({ signIn: SIGN_IN as SignInId, ...over });

/** The refusal an operation threw, or a failure. */
export async function refusal(work: Promise<unknown>) {
  const error = await work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  if (error === undefined) throw new Error('expected a refusal');
  return error as Error & { code?: string };
}
