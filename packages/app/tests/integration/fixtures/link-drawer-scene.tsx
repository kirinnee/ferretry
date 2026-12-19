/**
 * THE REAL APP over the fake machine (`mobile-scene.tsx`), with this plugin's connect parts built first, as `main.tsx` builds
 * them, so the slow-link indicator is drawn in the real drawer (the shared scene builds none). Fake data; no network.
 */
import { registeredConnect } from '../../../src/connect/provides.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { generated } from '../../../src/generated/surfaces.ts';
import { WebCryptoRelayCrypto } from '../../../src/session/webcrypto.ts';
import { memoryStore } from '../../../src/storage/records.ts';

const refuse = async (): Promise<never> => {
  throw new Error('this scene dials nothing');
};
const registered = registeredConnect(generated.surfaces, {
  crypto: new WebCryptoRelayCrypto(),
  subtle: window.crypto.subtle,
  indexedDB: null,
  openSocket: () => {
    throw new Error('this scene opens no socket');
  },
  now: () => Date.now(),
  after: (delayMs, run) => void window.setTimeout(run, delayMs),
  daemons: new DaemonList({ storage: memoryStore(), now: () => 1 }),
  pairDirect: refuse,
  pair: refuse,
});
await import('./mobile-scene.tsx');
for (const failure of registered.failures)
  console.warn(`${failure.plugin} could not set up its connect part: ${failure.reason}`);
