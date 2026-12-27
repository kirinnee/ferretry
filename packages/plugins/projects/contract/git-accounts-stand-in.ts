/**
 * STAND-IN for the one port Projects asks Git accounts through (see `logins-stand-in.ts`: a workspace dependency would change the Bun
 * install inputs and so the pinned Nix `outputHash`). Git accounts provides the real port (`GitAccountsApi.reach`, `git-accounts/contract/reach.ts`
 * says what it answers); the generator matches ports by NAME, so this states only what Projects reads, structurally. It is handed to Projects
 * alone and only inside a person's call. Not exported from the index.
 */
import { definePort } from '@ferretry/kernel/contract';

interface GitReachStandIn {
  reach?(repositories: readonly { readonly owner: string; readonly name: string }[]): Promise<{
    readonly accounts: readonly {
      readonly id: string;
      readonly login: string;
      readonly cause?: 'signed-out' | 'limit' | 'unreachable' | 'forbidden';
      readonly reach: readonly ('push' | 'read' | 'none' | 'unknown')[];
    }[];
    readonly limitUntil?: string;
    readonly notAsked: number;
  }>;
}
export const GitReachPort = definePort<GitReachStandIn>('git-accounts');
