import { afterAll, beforeAll } from 'bun:test';

const STEPS = [
  'decrypt',
  'deriveBits',
  'digest',
  'encrypt',
  'exportKey',
  'generateKey',
  'importKey',
  'sign',
  'verify',
] as const;

/**
 * A session's handshake is real cryptography on other threads: how many turns of the event loop it takes depends on how busy
 * the computer is. This counts the steps that are running, at both ends, for the tests of the file that calls it.
 *
 * Answers a wait for the end of them: `quiet` turns in a row in which none ran.
 */
export function cryptoSteps(): (quiet: number) => Promise<void> {
  let running = 0;
  beforeAll(() => {
    for (const name of STEPS) {
      const step = crypto.subtle[name] as (...given: unknown[]) => Promise<unknown>;
      const counted = async (...given: unknown[]): Promise<unknown> => {
        running += 1;
        try {
          return await step.apply(crypto.subtle, given);
        } finally {
          running -= 1;
        }
      };
      Object.defineProperty(crypto.subtle, name, { configurable: true, writable: true, value: counted });
    }
  });
  // The methods are the prototype's: without the counted ones, those show again.
  afterAll(() => {
    for (const name of STEPS) Reflect.deleteProperty(crypto.subtle, name);
  });
  return async quiet => {
    for (let turn = 0; turn < quiet; turn += 1) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      if (running > 0) turn = -1;
    }
  };
}
