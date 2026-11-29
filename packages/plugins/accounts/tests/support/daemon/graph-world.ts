/**
 * A real accounts daemon whose identity graph holds REAL links: two synthetic accounts are saved, and the links are the ones
 * the daemon noticed itself (a saved fill that worked, then the page moving on, reported through the Vault's `input.saved`
 * hook exactly as Browsers reports them). GitHub signs in THROUGH Google alice, and both are live in the identity `work`.
 * Synthetic ids, text and values only.
 */
import { expect } from 'bun:test';
import { AskSources, AskAnswerSchema, type AskSourceSpec } from '@ferretry/core-asks/contract';
import { FakeAsks, sourceKey } from '@ferretry/core-asks/contract/testing';
import { DEFAULT_GATE_CONFIG, FULL_DEVICE_GRANTS } from '@ferretry/core-gate/contract';
import { deviceStanding, ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { InputSavedLogins, type SavedLoginsProvider } from '@ferretry/core-vault/contract';
import { FakeSealedDocuments, FakeVault } from '@ferretry/core-vault/contract/testing';
import type { FerretId } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { fixedClock, type TestHost, testHost } from '@ferretry/kernel/testing';
import type { AccountList, SignInSummary } from '../../../contract/routes/index.ts';
import accounts from '../../../daemon/index.ts';

export const NOW = '2026-11-27T11:00:00.000Z';
export const PASSWORD = 'synthetic-graph-password-UNIQUE';
export const OTHER_PASSWORD = 'synthetic-graph-other-UNIQUE';

let source: AskSourceSpec | undefined;
let looked: () => SavedLoginsProvider | undefined = () => undefined;
const reader = implementDaemon(
  definePlugin({
    id: 'vault',
    title: 'Hook reader',
    version: '1.0.0',
    api: 5,
    core: true,
    kinds: [],
    hooks: { offers: [{ hook: InputSavedLogins }, { hook: AskSources }] },
  }),
  {
    build: ctx => {
      const found = ctx.hooks.provider(AskSources, sourceKey('sign-in-approval'));
      source = found === 'unavailable' ? undefined : found;
      looked = () => {
        const found = ctx.hooks.provider(InputSavedLogins, 'saved');
        return found === 'unavailable' ? undefined : found;
      };
      return {};
    },
  },
);

/** Who is asking right now: the owner at the machine, a ferret, or a paired device holding the `secrets` grants given. */
type Asker = 'owner' | 'ferret' | { readonly use: boolean; readonly configure: boolean; readonly stepUp?: boolean };

export interface GraphWorld {
  readonly h: TestHost;
  readonly approve: (entry: string) => ReturnType<NonNullable<AskSourceSpec['apply']>>;
  readonly provider: SavedLoginsProvider;
  readonly idOf: (account: string) => SignInSummary['id'];
  readonly as: (next: Asker) => void;
}

export async function graphWorld(): Promise<GraphWorld> {
  let asker: Asker = 'owner';
  const admission = new StandInAdmission(
    () =>
      asker === 'owner'
        ? ownerStanding()
        : asker === 'ferret'
          ? ferretStanding('F1' as FerretId)
          : deviceStanding(
              'device-u8',
              { ...FULL_DEVICE_GRANTS, secrets: { use: asker.use, configure: asker.configure } },
              asker.stepUp ?? true,
            ),
    () => ({ ...DEFAULT_GATE_CONFIG, security: { ...DEFAULT_GATE_CONFIG.security, stepUpOnActions: true } }),
  );
  const h = await testHost({
    plugins: [accounts, reader],
    gate: admission,
    clock: fixedClock(NOW),
    fakes: {
      gate: { audit: async () => undefined },
      vault: new FakeVault(),
      asks: new FakeAsks(),
      sealed: new FakeSealedDocuments(),
    },
  });
  const provider = looked() as SavedLoginsProvider;
  await provider.save(
    'GOOGLE',
    'Google alice',
    'accounts.google.com',
    { username: 'alice-fixture', password: PASSWORD },
    'new',
  );
  await provider.save('GITHUB', 'GitHub', 'github.com', { username: 'octo-fixture', password: OTHER_PASSWORD }, 'new');
  const listed = (await h.request('GET', '/v1/accounts')).json<AccountList>();
  const idOf = (account: string) =>
    listed.signIns.find(signIn => signIn.account === account)?.id as SignInSummary['id'];
  const via = await h.request('PUT', `/v1/accounts/sign-ins/${idOf('GITHUB')}`, {
    body: { method: { kind: 'google', via: 'GOOGLE' } },
  });
  expect(via.status, via.body).toBe(200);
  const noticeIn = async (account: string, host: string, identity: string, page: string) => {
    await provider.fill(account, 'password', 0);
    await provider.noticed?.({
      kind: 'filled',
      account,
      page: `${identity}-pg-${page}`,
      lifetime: 'lifetime-1',
      host,
      at: NOW,
    });
    await provider.noticed?.({
      page: `${identity}-pg-${page}`,
      lifetime: 'lifetime-1',
      identity,
      host,
      trail: [host],
      moved: true,
      at: NOW,
    });
  };
  await noticeIn('GOOGLE', 'accounts.google.com', 'work', '1');
  await noticeIn('GITHUB', 'github.com', 'work', '2');
  return {
    h,
    approve: entry => {
      if (source?.apply === undefined) throw new Error('no sign-in-approval source apply');
      return source.apply(
        AskAnswerSchema.parse({
          id: 'an_000000000000000000000000',
          ferret: 'owner-ferret',
          ask: 'A1',
          source: 'sign-in-approval',
          entry,
          effect: 'approve',
          by: { kind: 'device', holder: 'device-u8' },
          at: NOW,
        }),
      );
    },
    provider,
    idOf,
    as: next => {
      asker = next;
    },
  };
}
