import { describe, expect, test } from 'bun:test';
import type { z } from 'zod';
import {
  type StepUpClient,
  stepUpOptions,
  submitStepUp,
  submitUnlock,
  unlockOptions,
} from '../../../app/lib/step-up-client.ts';

/**
 * THE PASSKEY ACROSS BUILDS. An app opens a machine that is behind and asks for its update (`packages/app/src/client/frozen-routes.ts`): the
 * unlock and the step-up are then answered by an OLDER daemon. So these are the literal bytes of 5.0 on Dec 26: what the app sends may
 * gain no field (an older daemon refuses one it does not know), and what the daemon answered then must be readable for ever.
 */
const ORIGIN = 'https://ferretry-v5.pages.dev';
const OPTIONS =
  '{"challenge":"Y2hhbGxlbmdl","rpId":"ferretry-v5.pages.dev","allowCredentials":[{"type":"public-key","id":"aWQ"}],"timeout":60000}';
const ENDS = '2026-12-26T16:00:00.000Z';
const ASSERTION = { credentialId: 'aWQ', clientDataJSON: 'Y2Q', authenticatorData: 'YWQ', signature: 'c2ln' };

/** An older daemon: it answers its own literal bytes, and notes what it was sent. */
function olderDaemon(answer: string) {
  const sent: string[] = [];
  const client = {
    request: async (path: string, schema: z.ZodType, init: { method?: string; body?: unknown }) => {
      sent.push(
        `${init.method ?? 'GET'} ${path} ${typeof init.body === 'string' ? init.body : JSON.stringify(init.body)}`,
      );
      return schema.parse(JSON.parse(answer));
    },
  } as unknown as StepUpClient;
  return { client, sent };
}

describe('the passkey asked of a machine of another build', () => {
  test('its options: the app sends its own address and nothing more', async () => {
    const it = olderDaemon(OPTIONS);
    await unlockOptions(it.client, ORIGIN);
    await stepUpOptions(it.client, ORIGIN);
    expect(it.sent).toEqual([
      `POST /v1/unlock/options {"origin":"${ORIGIN}"}`,
      `POST /v1/step-up/options {"origin":"${ORIGIN}"}`,
    ]);
  });

  test('its proof: four fields, and the answer is when it ends', async () => {
    const unlock = olderDaemon(`{"unlockedUntil":"${ENDS}"}`);
    const stepUp = olderDaemon(`{"expiresAt":"${ENDS}"}`);
    await submitUnlock(unlock.client, ASSERTION);
    await submitStepUp(stepUp.client, ASSERTION);
    const body = '{"credentialId":"aWQ","clientDataJSON":"Y2Q","authenticatorData":"YWQ","signature":"c2ln"}';
    expect([...unlock.sent, ...stepUp.sent]).toEqual([`POST /v1/unlock ${body}`, `POST /v1/step-up ${body}`]);
  });
});
