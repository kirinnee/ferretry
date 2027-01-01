import type { KeptPasskey, YesPasskeyPorts } from '../../app/lib/kept-passkey.ts';

const bytes = (text: string): ArrayBuffer => new Uint8Array(new TextEncoder().encode(text)).buffer as ArrayBuffer;

/** A browser's passkeys as a card meets them: what it was asked to sign, and an answer, or an error, of the test's choosing. */
export function fakePasskeys(given: { kept?: KeptPasskey; fails?: string } = {}) {
  const asked: { challenge: Uint8Array; offered: boolean }[] = [];
  let kept = given.kept;
  const ports: YesPasskeyPorts = {
    credentials: {
      create: async () => {
        throw new DOMException('no', 'NotAllowedError');
      },
      get: async (options: CredentialRequestOptions) => {
        const { challenge, allowCredentials } = options.publicKey as PublicKeyCredentialRequestOptions;
        asked.push({ challenge: new Uint8Array(challenge as ArrayBuffer), offered: allowCredentials !== undefined });
        if (given.fails !== undefined) throw new DOMException('no', given.fails);
        return {
          type: 'public-key',
          id: 'dGhlLWlk',
          rawId: bytes('the-id'),
          response: { clientDataJSON: bytes('client'), authenticatorData: bytes('data'), signature: bytes('signed') },
        } as never;
      },
    } as YesPasskeyPorts['credentials'],
    origin: 'https://app.example',
    random: count => new Uint8Array(count),
    store: {
      read: () => kept,
      write: next => {
        kept = next;
      },
    },
  };
  return { ports, asked, kept: () => kept };
}
