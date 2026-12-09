import { describe, expect, test } from 'bun:test';
import { cap } from '@ferretry/core-gate/contract';
import manifest from '../../../manifest.ts';

const declaredRoutes = (): readonly { key: string; caller?: string; noStore?: boolean; capability?: unknown }[] =>
  (manifest.actions?.routes ?? []) as never;

/** The kept-words routes are declared by the manifest; their behaviour is `stream-kept.test.ts`. */
describe('the kept-words routes (V-5)', () => {
  test("they are a person's, behind voice.use, and never cached", () => {
    for (const verb of ['send', 'drop']) {
      const route = declaredRoutes().find(r => r.key === `POST /v1/voice/kept/:turn/${verb}`);
      expect(route?.caller).toBe('person');
      expect(route?.noStore).toBe(true);
      expect(route?.capability).toEqual(cap('voice', 'use'));
    }
  });
});
