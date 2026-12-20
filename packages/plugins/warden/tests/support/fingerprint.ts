import { createHmac } from 'node:crypto';

/** A keyed digest like the daemon's (`episodeFingerprint`), under a fixed key, for the tests that stand in for the state port. */
export const testFingerprint = async (text: string): Promise<string> =>
  createHmac('sha256', 'unit-test-key').update(text).digest('hex').slice(0, 32);
