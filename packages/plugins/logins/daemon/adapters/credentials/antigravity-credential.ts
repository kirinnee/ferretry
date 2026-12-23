import type { MachineCredentialSource } from '@ferretry/core-ferrets/contract';
import type { RootsPort, SharedCredential } from '@ferretry/kernel/contract';

function absent(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'refusal' in error && error.refusal === 'absent';
}

/** The machine's one Antigravity sign-in. The kernel names and judges its file; Logins never opens or copies it. */
export function antigravityCredentialSource(roots: Pick<RootsPort, 'shareCredential'>): MachineCredentialSource {
  return {
    async credential() {
      try {
        const credential = await roots.shareCredential({
          host: 'antigravity',
          file: 'antigravity-oauth-token-unified',
          receiver: 'antigravity',
        });
        let onboarding: SharedCredential | undefined;
        try {
          onboarding = await roots.shareCredential({
            host: 'antigravity',
            file: 'onboarding.json',
            receiver: 'antigravity',
          });
        } catch (error: unknown) {
          // An absent owner file is optional. A linked, shared or otherwise refused file must fail closed.
          if (!absent(error)) throw error;
        }
        return {
          kind: 'file',
          credential,
          ...(onboarding === undefined ? {} : { files: { 'onboarding.json': onboarding } }),
        };
      } catch (error: unknown) {
        // Kernel refusals can sit beside a credential. Quote none of them, even for an unexpected failure.
        return {
          kind: 'unavailable',
          sentence: absent(error)
            ? 'Antigravity is not signed in on this machine; press Sign in with Google in Settings › Logins, then start the ferret again.'
            : "Antigravity's sign-in files cannot be shared safely on this machine; check them in your terminal, then start the ferret again",
        };
      }
    },
  };
}
