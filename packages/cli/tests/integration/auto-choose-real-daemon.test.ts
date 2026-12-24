import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * `fy new --auto` on a REAL daemon: the machine's default runtime is not the model the routing prompt asks for, and
 * `--auto` must start on the model the prompt names, never on the default. (R1 of step 2; invented names only.)
 */

setDefaultTimeout(240_000);

const PROMPT = 'Everyday coding: model-b. Chores: model-a at low. Never model-c.';

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon([{ id: 'f1', mode: 'auto' }], {
    'config/logins/la.yaml': 'harness: claude-code\nstore: ferretry\n',
    'config/logins/lb.yaml': 'harness: claude-code\nstore: ferretry\n',
    'config/profiles/plain.yaml': 'contents: []\n',
    'config/runtimes/ra.yaml': 'login: la\nprofile: plain\n',
    'config/runtimes/rb.yaml': 'login: lb\nprofile: plain\n',
    'config/runtimes.yaml': 'defaultRuntime: ra\n',
    'config/packs.yaml': `routing:\n  prompt: ${JSON.stringify(PROMPT)}\n`,
  });
});
afterAll(async () => await daemon?.dispose());

describe('fy new --auto on a real daemon', () => {
  it('PROBE: what recommend lists and what a bare auto start answers', async () => {
    const recommended = await daemon.fy('owner', ['recommend', '--json']);
    const started = await daemon.call(
      'POST',
      '/v1/ferrets',
      { folder: daemon.home, prompt: 'x', mode: 'auto', auto: true },
      {
        'x-fy-request-id': crypto.randomUUID(),
      },
    );
    expect(
      JSON.stringify({
        code: recommended.code,
        rec: (
          recommended.json as {
            available?: {
              model: string;
              runtime: string;
              ready: boolean;
              named?: number;
              refusal?: { code: string; message: string };
            }[];
            next?: string;
          }
        )?.available?.map(o => [o.model, o.runtime, o.ready, o.named, o.refusal?.code, o.refusal?.message]),
        next: (recommended.json as { next?: string })?.next,
        err: recommended.err.slice(0, 500),
        started,
      }),
    ).toBe('probe');
  });
});
