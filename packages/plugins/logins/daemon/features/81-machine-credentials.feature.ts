import { antigravityCredentialSource } from '../adapters/credentials/antigravity-credential.ts';
import { kiroCredentialSource } from '../adapters/credentials/kiro-credential.ts';
import type { LoginsFeature } from './types.ts';

/** Machine sign-ins have no login id or login kind: Logins mints their opaque credential through this separate hook. */
export default {
  id: 'machine-credentials',
  register: ({ kernel }) => ({
    hooks: {
      'machine.credentials:antigravity': antigravityCredentialSource(kernel.roots),
      // Kiro's own CLI holds its sign-in: there is no file to place, so Logins answers that there is nothing to share.
      'machine.credentials:kiro': kiroCredentialSource,
    },
  }),
} satisfies LoginsFeature;
