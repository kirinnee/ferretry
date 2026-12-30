import type { FerretId } from '@ferretry/kernel/contract';
import { padInputValue, type PageFacts, type SignInPageStep } from '../../../../contract/index.ts';
import { SavedLoginsThroughHook } from '../../../../daemon/adapters/inputs/saved-logins.ts';
import type { SavedLoginsProvider, ClearOutcome } from '../../../../contract/index.ts';
import { InputHoldsOverService } from '../../../../daemon/adapters/inputs/holds.ts';
import { EphemeralValues } from '../../../../daemon/lib/inputs/ephemeral-values.ts';
import type { InputCaller } from '../../../../daemon/lib/inputs/ports.ts';
import { InputRequestService, type InputRequestServiceDependencies } from '../../../../daemon/lib/inputs/service.ts';
import type { VaultSignInRun } from '../../../../daemon/lib/sign-in-run/run.ts';

// The world the service-level rows (unit and integration) run in: the real input service on fakes of the browser,
// the agenda and the journal. Shared so the integration row asks the real tab decision of the same service.
// Made-up values: nothing here is a real account.
export const ORIGIN = 'https://login.example.com';
export const NAME = 'sam-example-user';
export const SECRET = 'correct-horse-battery-9';
export const ONE_TIME = '482913';
export const FERRET = 'mvv6b4qw-49d0158d' as FerretId;
export const OTHER = 'mvv6b4qw-0000aaaa' as FerretId;
export const HOST: InputCaller = { kind: 'owner', actor: { kind: 'host' }, carrier: 'loopback' };

export const flush = async (): Promise<void> => {
  for (let tick = 0; tick < 30; tick += 1) await Promise.resolve();
};

export function pageFacts(
  roles: readonly ('username' | 'password' | 'code')[],
  pageId = 'page-1',
  origin = ORIGIN,
): PageFacts {
  return {
    kind: 'page',
    pageId,
    pageLifetime: 'life-1',
    origin,
    secure: true,
    navigationId: 'nav-1',
    fields: roles.map((role, index) => ({
      fieldId: role,
      frameOrigin: origin,
      frameId: 'frame-1',
      backendNodeId: index + 1,
      field:
        role === 'username'
          ? { tag: 'input', type: 'text', name: 'email', autocomplete: 'username' }
          : role === 'code'
            ? { tag: 'input', type: 'text', name: 'otp', autocomplete: 'one-time-code' }
            : { tag: 'input', type: 'password', name: 'pw', autocomplete: 'current-password' },
      box: { x: 0, y: index * 40, w: 200, h: 30 },
      visible: true,
    })),
  };
}

export const step = (kind: 'username' | 'password' | 'login' | 'code', origin = ORIGIN): SignInPageStep => ({
  kind,
  origin,
  fields: (kind === 'login' ? (['username', 'password'] as const) : ([kind] as const)).map(role => ({
    role,
    selector: `#${role}`,
  })),
});

export const ASK = { page: 'page-1', start: ORIGIN, first: step('login') };

export function build(
  options: {
    logins?: boolean;
    signIns?: readonly unknown[];
    accounts?: readonly unknown[];
    scripts?: { running?: boolean };
    /**
     * Put the REAL hook adapter in front of a provider that answers the way members (kept ways are recorded in `kept`), so a row
     * proves the way reaches Accounts' provider and not a stand-in. `way`: what the provider answers when asked for a way.
     */
    hook?: { way?: 'kept' | 'broken' | 'none' | 'other'; keepWay?: boolean };
    /** The way Accounts says it kept for the start (on the plain provider, which answers no listing schema). */
    way?: unknown;
    /** From this call of `listing` on the store cannot be read (the first call is the open's own). */
    listingFailsFrom?: number;
    /** From this call of `listing` on these accounts and sign-ins are there (one came in between). */
    accountsFrom?: { call: number; accounts: unknown[]; signIns: unknown[] };
    /** What the saved account types, by role (the made-up values of the rows). */
    fills?: Partial<Record<'username' | 'password' | 'totp', string>>;
    /** The saved account's `fill` call number `at` (the first is 1) waits for this before it answers: a slow store. */
    fillGate?: { at: number; until: Promise<void> };
    /** The saved account's `fill` throws from this call on (the first call is 1). */
    fillThrowsFrom?: number;
    /** The first `save` of one Save answer throws (the store is not there). */
    failFirstSave?: boolean;
    /** The second `save` of one Save answer throws (the username's own address cannot be added). */
    failSecondSave?: boolean;
    /** Accounts takes no signed-in report (a provider without the method). */
    noSignedIn?: boolean;
    /** Accounts refuses the signed-in report. */
    signedInFails?: boolean;
    /** Holds every write of the page open until it is released: a slow site. */
    typeGate?: Promise<void>;
    /** What the page answers when its typed boxes are emptied (default: no node held a value). */
    clear?: () => Promise<ClearOutcome>;
    /** The daemon's timer (default: one that never fires). */
    timers?: InputRequestServiceDependencies['timers'];
    /** The observer that keeps a sign-in's form history is there: what it was told is in `shown`. */
    observer?: boolean;
    /** From the first save on, the listing holds what was saved: its account and a sign-in at the saved host. */
    followSave?: boolean;
    /** The journal itself, in place of the recording fake: lets a row put the real one over an in-memory folder. */
    journal?: InputRequestServiceDependencies['journal'];
  } = {},
) {
  const clock = { ms: Date.parse('2026-12-27T10:00:00.000Z') };
  const values = new EphemeralValues({ now: () => clock.ms });
  const world = {
    facts: pageFacts(['username', 'password']) as PageFacts | undefined,
    noSavedSignIns: false,
    /** What the page answers to a write: `typed` unless a row says the target refused it. */
    typeResult: 'typed' as 'typed' | 'target_changed',
    live: new Set<string>([FERRET, OTHER]),
  };
  const typed: string[] = [];
  const tells: string[] = [];
  const events: unknown[] = [];
  const audits: unknown[] = [];
  const closed: string[] = [];
  /** What the saved logins were asked to keep: the id, label, host, the fields and the mode. Test-only: a real store is never this open. */
  const keptWays: unknown[] = [];
  /** Every card the agenda was asked to raise, as the Vault said it. */
  const cards: unknown[] = [];
  const saves: { id: string; label: string; match: string | undefined; fields: unknown; mode: unknown }[] = [];
  /** What the Vault told Accounts of a page that is signed in, in order. */
  const signed: { account: string; page: string; lifetime: string; host: string; at: string }[] = [];
  /** What the observer was told is shown: the sign-in and the address of the form (never more of it). */
  const shown: { signIn: string; origin: string }[] = [];
  let card = 1;
  let id = 1;
  let listingCalls = 0;
  /** The roles the saved account was asked for, in order (never the values). */
  const fillLog: string[] = [];
  const deps: InputRequestServiceDependencies = {
    target: {
      observe: async (_session, target) =>
        world.facts === undefined
          ? { ok: false, reason: 'target_gone' }
          : {
              ok: true,
              facts: { ...world.facts, pageId: target.key },
              ...(world.noSavedSignIns ? { noSavedSignIns: true as const } : {}),
            },
      type: async (_session, _target, list) => {
        if (options.typeGate !== undefined) await options.typeGate;
        if (world.typeResult !== 'typed') return world.typeResult;
        typed.push(...list.map(value => value.text));
        return 'typed';
      },
      clear: options.clear ?? (async () => 'moved'),
    },
    agenda: {
      raise: async (_session, raised) => {
        cards.push(raised);
        return { ok: true, id: `A${card++}` as never };
      },
      close: async (_session, agenda) => void closed.push(agenda),
      promptOf: async () => 'a prompt',
    },
    notifier: { tell: async (_session, _agenda, message) => void tells.push(message) },
    journal: options.journal ?? {
      // What the real journal keeps of a request: its target, prompt and the fields' labels, never the card.
      publish: async (_session, event, request) =>
        void events.push({
          event,
          kept:
            request === undefined
              ? undefined
              : { target: request.target, prompt: request.prompt, fields: request.fields },
        }),
      history: async () => [],
    },
    audit: {
      record: async (...entry) => void audits.push(entry),
      saved: async (...entry) => void audits.push(entry),
      stored: async (...entry) => void audits.push(entry),
    },
    clock: { now: () => clock.ms },
    ids: { requestId: () => (id++).toString(16).padStart(32, '0') },
    timers: options.timers ?? { after: async () => await new Promise<void>(() => undefined) },
    sessions: { ended: async session => !world.live.has(session), all: async () => [FERRET, OTHER] },
    values,
    redact: async text => values.scrubAll(text),
    ...(options.logins !== false && options.hook !== undefined
      ? {
          logins: new SavedLoginsThroughHook(
            () =>
              ({
                listing: async () => ({ accounts: options.accounts ?? [], signIns: options.signIns ?? [] }),
                save: async (id: string, label: string, match: string | undefined, fields: unknown, mode: unknown) =>
                  void saves.push({ id, label, match, fields, mode }),
                choice: async () => ({}),
                observeSignIn: async () => undefined,
                checkedByUse: async () => undefined,
                ...(options.hook?.way === 'none'
                  ? {}
                  : {
                      way: async (start: string) =>
                        options.hook?.way === 'broken'
                          ? { start, steps: 'nope' }
                          : options.hook?.way === 'other'
                            ? {
                                start: 'https://other.example.com',
                                steps: [{ origin: 'https://other.example.com', kind: 'code', codeFrom: 'app' }],
                              }
                            : [...keptWays].reverse().find(way => (way as { start: string }).start === start),
                    }),
                ...(options.hook?.keepWay === false
                  ? {}
                  : { keepWay: async (way: unknown) => void keptWays.push(way) }),
              }) as unknown as SavedLoginsProvider,
          ),
        }
      : {}),
    ...(options.logins === false || options.hook !== undefined
      ? {}
      : {
          logins: {
            listing: async () => {
              listingCalls += 1;
              if (options.listingFailsFrom !== undefined && listingCalls >= options.listingFailsFrom)
                throw new Error('the store cannot be read');
              const later =
                options.accountsFrom !== undefined && listingCalls >= options.accountsFrom.call
                  ? options.accountsFrom
                  : undefined;
              const kept = options.followSave === true ? saves.at(0) : undefined;
              if (kept !== undefined)
                return {
                  accounts: [
                    ...(later?.accounts ?? []),
                    { id: kept.id, label: kept.label, fields: { password: true }, factors: [] },
                  ],
                  signIns: [
                    ...(later?.signIns ?? []),
                    {
                      id: `si_${kept.id}`,
                      account: kept.id,
                      place: { kind: 'site', domains: [kept.match], match: [] },
                      method: { kind: 'password' },
                    },
                  ],
                };
              return {
                accounts: later?.accounts ?? options.accounts ?? [],
                signIns: later?.signIns ?? options.signIns ?? [],
              };
            },
            ...(options.way === undefined ? {} : { way: async () => options.way }),
            fill: async (_id: string, role: 'username' | 'password' | 'totp') => {
              fillLog.push(role);
              if (options.fillGate?.at === fillLog.length) await options.fillGate.until;
              if (options.fillThrowsFrom !== undefined && fillLog.length >= options.fillThrowsFrom)
                throw new Error('the account could not be read');
              const text = options.fills?.[role];
              if (text === undefined) throw new Error('no such value');
              return text;
            },
            ...(options.noSignedIn === true
              ? {}
              : {
                  signedIn: async (report: (typeof signed)[number]) => {
                    signed.push(report);
                    if (options.signedInFails === true) throw new Error('Accounts does not take the report');
                  },
                }),
            save: async (id: string, label: string, match: string | undefined, fields: unknown, mode: unknown) => {
              saves.push({ id, label, match, fields, mode });
              if (
                (options.failFirstSave === true && saves.length === 1) ||
                (options.failSecondSave === true && saves.length === 2)
              )
                throw new Error('the store broke off');
            },
          } as unknown as NonNullable<InputRequestServiceDependencies['logins']>,
        }),
    scripts: { scriptedOrigins: () => ({ hosts: new Map<string, number>(), ...options.scripts }) },
    ...(options.observer === true
      ? {
          observer: {
            delivered: async () => undefined,
            tainted: () => false,
            shown: async (signIn: string, facts: { origin?: string }) =>
              void shown.push({ signIn, origin: facts.origin ?? '' }),
          } as unknown as NonNullable<InputRequestServiceDependencies['observer']>,
        }
      : {}),
  };
  const service = new InputRequestService(deps);
  const holds = new InputHoldsOverService(service);
  return {
    service,
    holds,
    world,
    typed,
    tells,
    events,
    audits,
    closed,
    clock,
    values,
    saves,
    signed,
    keptWays,
    cards,
    fillLog,
    shown,
  };
}

export type Built = ReturnType<typeof build>;

export async function open(t: Built, ferret: FerretId = FERRET) {
  const opened = await t.service.signIns.open(ferret, ASK);
  if (!opened.ok) throw new Error(opened.error);
  return opened.value as VaultSignInRun;
}

/** One owner press on whatever the card asks now. */
export async function press(
  t: Built,
  ferret: FerretId,
  run: VaultSignInRun,
  texts: Record<string, string>,
): Promise<void> {
  const [request] = await t.service.list(HOST, ferret);
  await t.service.deliver(
    ferret,
    request?.id as string,
    {
      deliveryId: `d${Math.random().toString(16).slice(2, 10)}` as never,
      observedDigest: request?.observedDigest as string,
      fields: Object.entries(texts).map(([field, text]) => ({ field, padded: padInputValue(text) })),
      submit: true,
    },
    HOST,
  );
  void run;
}

export async function signedIn(t: Built, ferret: FerretId = FERRET) {
  const run = await open(t, ferret);
  const pending = run.step(step('login'));
  await flush();
  await press(t, ferret, run, { username: NAME, password: SECRET });
  await pending;
  return run;
}
