import type { KeptPasskey, YesPasskeyPorts } from '../../../../app/lib/kept-passkey.ts';
import { makeYesPasskey } from '../../../../app/lib/make-passkey.ts';
import { signYes } from '../../../../app/lib/sign-yes.ts';
import { assertPasskey } from '@ferretry/app';

/** The page's own functions over the browser's real `navigator.credentials`, for a test to press. */
let kept: KeptPasskey | undefined;
const ports: YesPasskeyPorts = {
  credentials: {
    create: async options => await navigator.credentials.create(options),
    get: async options => await navigator.credentials.get(options),
  },
  origin: location.origin,
  random: bytes => crypto.getRandomValues(new Uint8Array(bytes)),
  store: {
    read: () => kept,
    write: made => {
      kept = made;
    },
  },
};
Object.assign(window, {
  yes: {
    make: async () => await makeYesPasskey(ports),
    sign: async (words: Parameters<typeof signYes>[1]) => (await signYes(ports, words)).proof,
    forget: () => {
      kept = undefined;
    },
    known: () => kept?.id,
    /** What a daemon could have signed: the ordinary unlock, with this passkey's id and a challenge of the daemon's choosing. */
    unlock: async (challenge: string) =>
      await assertPasskey(ports.credentials, {
        challenge,
        rpId: location.hostname,
        allowCredentials: [{ type: 'public-key', id: kept?.id ?? '' }],
      }).then(
        answer => ({ ok: true as const, answer }),
        (reason: unknown) => ({ ok: false as const, said: (reason as Error).message }),
      ),
  },
});
