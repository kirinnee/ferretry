/**
 * STAND-IN for the port Browsers `uses` and cannot import (Accounts already depends on Browsers, so a workspace dependency back
 * would be a package cycle, and would change the Bun install inputs). The generator matches ports by NAME: Accounts provides the
 * real `accounts` port, and this states only the one member it answers, structurally, so Accounts' own interface is assignable to it.
 *
 * Browsers READS Accounts' `GET /v1/accounts/identity-links` from Settings › Browser › Identities ("Signed-in accounts") and
 * declares the consumption here. It never reads or writes a sign-in itself: Accounts owns which account an identity holds
 * (docs/input-requests.md, "Where each account lives"). Replace with the real contract import when a dependency is added for
 * another reason (a manifest may import another contract; a contract file may not).
 */
import { definePort } from '@ferretry/kernel/contract';

/** Accounts' one read by place, as Browsers could use it. Browsers calls none of it today: the port states the consumption. */
export interface SignedInAccountsApi {
  signInsFor?(place: string): Promise<readonly object[]>;
}
export const AccountsPort = definePort<SignedInAccountsApi>('accounts');
