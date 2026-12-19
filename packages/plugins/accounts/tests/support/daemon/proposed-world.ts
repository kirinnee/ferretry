/**
 * A daemon with ONE recipe proposal raised the way production raises it: a ferret calls `account_propose`, the daemon files the
 * proposal and raises its ask through Asks, and the item the board then holds is read back. Nothing here names an ask, a ref or a
 * card. Synthetic ids and text only.
 */
import { expect } from 'bun:test';
import type { AskFull, AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate, ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeSealedDocuments, FakeVault } from '@ferretry/core-vault/contract/testing';
import type { FerretId } from '@ferretry/kernel/contract';
import { ferret, fixedClock, testHost, type TestHost } from '@ferretry/kernel/testing';
import { type SignInApprovalOnScreen, SignInApprovalOnScreenSchema } from '../../../contract/index.ts';
import type { SignInSummary } from '../../../contract/routes/index.ts';
import accounts from '../../../daemon/index.ts';

/** The ferret that proposes, and so the board its ask is raised on (unless the asks redirect it). */
export const PROPOSER = 'F1';
export const BASE_RECIPE = 'Original steps';
export const PROPOSED_RECIPE = 'Original steps\nChoose the passkey';
export const PROPOSAL_WHY = 'The page offers a passkey';

export interface ProposedWorld {
  readonly h: TestHost;
  readonly store: StubAsksV2Store;
  readonly asks: AsksApiV2;
  readonly signIn: SignInSummary['id'];
  /** The proposal's ask as the store holds it, read back after the ferret's call. */
  readonly item: AskFull;
}

/**
 * What Agenda hands Accounts' renderer for this ask: its raise key (the card's name), the ask's own words and the ferret it is
 * about (`SignInApprovalOnScreen`). Agenda owns the mapping and a package reaches another's halves only through the
 * contract, so the join between the two proofs is this contract shape.
 */
export function onScreenOf(item: AskFull): SignInApprovalOnScreen {
  return SignInApprovalOnScreenSchema.parse({
    raiseKey: item.raiseKey,
    subject: item.title,
    why: item.why,
    ferret: PROPOSER,
    ferretName: 'judson',
  });
}

export async function proposedWorld(store: StubAsksV2Store = new StubAsksV2Store()): Promise<ProposedWorld> {
  const asks = store.view('accounts');
  const h = await testHost({
    plugins: [accounts],
    clock: fixedClock('2026-11-01T12:00:00.000Z'),
    gate: new StandInAdmission(request =>
      request.arrival.kind === 'local' && request.arrival.privileged
        ? ferretStanding(PROPOSER as FerretId)
        : ownerStanding(),
    ),
    uses: { agentControl: { allows: async () => true }, ferrets: { workFolder: async () => ({ folder: '/work/f1' }) } },
    fakes: { vault: new FakeVault(), sealed: new FakeSealedDocuments(), asks, gate: new FakeGate() },
  });
  await h.request('PUT', '/v1/accounts/GITHUB', {
    body: { label: 'GitHub', username: 'octo-fixture', password: 'synthetic-proposed-world-password' },
  });
  const added = await h.request('POST', '/v1/accounts/GITHUB/sign-ins', {
    body: { place: { kind: 'site', domains: ['github.com'], match: ['github.com'] }, recipe: BASE_RECIPE },
  });
  const signIn = added.json<SignInSummary>().id;
  const proposed = await h.tool(
    'account_propose',
    { signIn, recipe: PROPOSED_RECIPE, why: PROPOSAL_WHY },
    { as: ferret(PROPOSER) },
  );
  expect(proposed.isError === true, proposed.text).toBe(false);
  const row = (await asks.find({ sort: '-at', limit: 1 })).rows[0];
  const item = (await asks.show(row?.id as never)) as AskFull;
  return { h, store, asks, signIn, item };
}
