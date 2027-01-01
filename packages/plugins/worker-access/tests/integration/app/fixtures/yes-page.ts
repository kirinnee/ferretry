import { makeYesPasskey, signYes, type YesPasskeyPorts } from '../../../../app/lib/yes-passkey.ts';
import { assertPasskey } from '@ferretry/app';

/** The page's own functions over the browser's real `navigator.credentials`, for a test to press. */
let id: string | undefined;
const ports: YesPasskeyPorts = {
  credentials: {
    create: async options => await navigator.credentials.create(options),
    get: async options => await navigator.credentials.get(options),
  },
  origin: location.origin,
  random: bytes => crypto.getRandomValues(new Uint8Array(bytes)),
  store: {
    read: () => id,
    write: made => {
      id = made;
    },
  },
};
Object.assign(window, {
  yes: {
    make: async () => await makeYesPasskey(ports),
    sign: async (words: Parameters<typeof signYes>[1]) => (await signYes(ports, words)).proof,
    forget: () => {
      id = undefined;
    },
    known: () => id,
    /** What a daemon could have signed: the ordinary unlock, with this passkey's id and a challenge of the daemon's choosing. */
    unlock: async (challenge: string) =>
      await assertPasskey(ports.credentials, {
        challenge,
        rpId: location.hostname,
        allowCredentials: [{ type: 'public-key', id: id ?? '' }],
      }).then(
        answer => ({ ok: true as const, answer }),
        (reason: unknown) => ({ ok: false as const, said: (reason as Error).message }),
      ),
  },
});
