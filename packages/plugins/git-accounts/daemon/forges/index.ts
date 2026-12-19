/** The forges Git accounts knows, one per entry of `GIT_PROVIDERS`. The record's type makes a missing one a compile error. */
import type { GitProvider } from '../../contract/index.ts';
import type { Forge } from './forge.ts';
import { GITHUB } from './github.ts';

export type { Forge } from './forge.ts';

const FORGES: Readonly<Record<GitProvider, Forge>> = { github: GITHUB };

/** The forge for a provider (total: `provider` is already one of `GIT_PROVIDERS`). */
export const forgeFor = (provider: GitProvider): Forge => FORGES[provider];
