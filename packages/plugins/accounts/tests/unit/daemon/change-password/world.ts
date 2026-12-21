import type {
  BrowserChangeAnswer,
  BrowserChangeValues,
  BrowserStopAsk,
  BrowserVerifyAnswer,
} from '@ferretry/plugin-browsers/contract';
import type { AccountId, AccountList } from '../../../../contract/routes/index.ts';
import { PasswordChanges } from '../../../../daemon/lib/change-password/service.ts';

/**
 * W4-1b, the service over a fake site: the ferret can only ASK; the owner's one yes starts it; the page is found well-known first, then
 * recorded, else the run stops; the new password is made to the site's own rules and sealed as PENDING; it becomes current only after a
 * verified sign-in; a failed verify keeps the old current and the pending visible; another host stops; nothing secret is in anything it says.
 */
export const OLD = 'old-password-OLD-1';
export const GITHUB = 'GITHUB' as AccountId;

export const account = (over: Record<string, unknown> = {}) => ({
  id: GITHUB,
  label: 'GitHub work',
  fields: { password: true },
  factors: [],
  signIns: ['si_0000000000000001'],
  key: 'L1',
  username: 'octo',
  ...over,
});
export const listing = (
  accounts: unknown[] = [account()],
  domains = ['github.com'],
): Pick<AccountList, 'accounts' | 'signIns'> =>
  ({
    accounts,
    signIns: [
      {
        id: 'si_0000000000000001',
        account: GITHUB,
        place: { kind: 'site', domains, match: domains },
        method: { kind: 'password' },
      },
    ],
  }) as never;

export interface World {
  readonly service: PasswordChanges;
  readonly pending: { host: string; value: string }[];
  readonly state: { current: string; pending?: string; promoted: number; typed: string[] };
  readonly told: string[];
  readonly audited: unknown[];
  readonly raised: unknown[];
  readonly closed: { id: string; reason: string }[];
  readonly stops: BrowserStopAsk[];
  readonly calls: { change: { url: string; fallback?: string }[]; verify: { url: string }[] };
  readonly sent: string[];
}

export function world(
  over: {
    list?: Pick<AccountList, 'accounts' | 'signIns'>;
    switchOf?: 'auto' | 'ask-first' | 'never';
    change?: (values: BrowserChangeValues, url: string, fallback?: string) => Promise<BrowserChangeAnswer>;
    verify?: (password: string | undefined) => Promise<BrowserVerifyAnswer>;
    cap?: boolean;
    listThrows?: boolean;
    noBrowsers?: boolean;
    profileOf?: () => Promise<string>;
    beginThrows?: boolean;
    promote?: boolean;
    now?: { ms: number };
  } = {},
): World {
  const state: World['state'] = { current: OLD, promoted: 0, typed: [] };
  const pending: World['pending'] = [];
  const told: string[] = [];
  const audited: unknown[] = [];
  const raised: unknown[] = [];
  const closed: World['closed'] = [];
  const stops: BrowserStopAsk[] = [];
  const calls: World['calls'] = { change: [], verify: [] };
  const sent: string[] = [];
  const now = over.now ?? { ms: 1_000 };
  let counter = 0;
  let ids = 0;
  const service = new PasswordChanges({
    asks: {
      raise: async (ferret, card) => {
        raised.push({ ferret, ...card });
        return { ok: true, id: `A${String(++counter)}` };
      },
      close: async (id, reason) => void closed.push({ id, reason }),
      openChanges: async () => [{ id: 'A99' }],
    },
    notifier: { tell: async (_ferret, _id, message) => void told.push(message) },
    accounts: {
      listing: async () => {
        if (over.listThrows === true) throw new Error('unreadable');
        const list = over.list ?? listing();
        return {
          ...list,
          accounts: list.accounts.map(account => ({
            ...account,
            ...(state.pending === undefined ? {} : { pendingChange: { host: 'github.com', startedAt: 'now' } }),
          })),
          keys: new Map(list.accounts.map(account => [account.id, (account as unknown as { key: string }).key])),
        };
      },
      beginPending: async (_id, host, value) => {
        if (over.beginThrows === true) throw new Error('sealed store is closed');
        pending.push({ host, value });
        state.pending = value;
        return `seal${String(pending.length)}`;
      },
      holdPending: async () => true,
      releasePending: () => undefined,
      promotePending: async (_id, expected) => {
        if (over.promote === false || expected !== `seal${String(pending.length)}`) return false;
        if (state.pending === undefined) return false;
        state.current = state.pending;
        delete state.pending;
        state.promoted += 1;
        return true;
      },
    },
    switchOf: () => over.switchOf ?? 'ask-first',
    values: {
      password: async (_id, which) => (which === 'current' ? state.current : state.pending),
      username: async () => 'octo',
    },
    browsers: () =>
      over.noBrowsers === true
        ? undefined
        : {
            change: async ask => {
              calls.change.push({ url: ask.url, ...(ask.fallback === undefined ? {} : { fallback: ask.fallback }) });
              if (over.change !== undefined) return await over.change(ask.values, ask.url, ask.fallback);
              const current = await ask.values.current();
              const next = await ask.values.next({
                minLength: 12,
                maxLength: 20,
                classes: ['lower', 'upper', 'digit'],
              });
              state.typed.push(`${current ?? ''}|${next ?? ''}`);
              return { status: 'submitted' };
            },
            verify: async ask => {
              calls.verify.push({ url: ask.url });
              const password = await ask.password();
              if (over.verify !== undefined) return await over.verify(password);
              return password === state.pending
                ? { status: 'verified' }
                : { status: 'stopped', step: 'password', why: 'wrong', typed: true };
            },
          },
    profileOf: async () => (over.profileOf === undefined ? 'work' : await over.profileOf()),
    stopped: async ask => {
      stops.push(ask);
      return { request: 'A77', choice: Promise.resolve('stop' as const) };
    },
    audit: async event => void audited.push(event),
    cap: { take: () => over.cap !== false },
    nowMs: () => now.ms,
    ids: () => `pc_${String(++ids).padStart(24, '0')}` as never,
  });
  return { service, pending, state, told, audited, raised, closed, stops, calls, sent };
}

export const settle = async (until: () => boolean): Promise<void> => {
  for (let tries = 0; tries < 200 && !until(); tries += 1) await new Promise(resolve => setTimeout(resolve, 1));
};

/** Every string a world made, to prove no password is in any of them. */
export const everything = (w: World, extra: unknown[] = []): string =>
  JSON.stringify([w.told, w.audited, w.raised, w.stops, w.service.cards(), extra]);
