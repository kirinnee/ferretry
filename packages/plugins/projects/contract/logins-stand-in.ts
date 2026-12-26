/**
 * STAND-IN for the one port Projects reads Logins through, for the same reason Warden has its own (`warden/contract/others.ts`):
 * a new workspace dependency would change the Bun install inputs and so the pinned Nix `outputHash`. Logins provides the real
 * port; the generator matches ports by NAME, so this states only what the app half reads (`GET /v1/logins`, to name each
 * runtime with the one name function of Runtimes), structurally. Replace with the real contract import when a dependency
 * is added for another reason (a manifest may import another contract; a contract file may not). Not exported from the index.
 */
import { definePort } from '@ferretry/kernel/contract';

interface LoginFactsStandIn {
  list(): Promise<{ readonly logins: readonly object[] }>;
}
export const LoginsPort = definePort<LoginFactsStandIn>('logins');
