import { antigravityCredentialSource } from '../adapters/credentials/antigravity-credential.ts';
import type { LoginsFeature } from './types.ts';

/** Machine sign-ins have no login id or login kind: Logins mints their opaque credential through this separate hook. */
export default {
  id: 'machine-credentials',
  register: ({ kernel }) => ({
    hooks: { 'machine.credentials:antigravity': antigravityCredentialSource(kernel.roots) },
  }),
} satisfies LoginsFeature;
