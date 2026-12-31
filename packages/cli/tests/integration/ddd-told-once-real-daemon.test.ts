import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { bootShop, steps } from './support/ddd-steps.ts';
import type { RealDaemon } from './support/real-daemon.ts';

/**
 * WHAT A PROJECT'S FILE SAYS IS TOLD ONCE, BY LINE (docs/ddd.md), over a real daemon: a project with no contexts file is told so after its first triage, then
 * nothing; a file it later has that cannot be read is another line and is told once, then nothing. A file of its own: each file here boots a daemon.
 */

setDefaultTimeout(120_000);

describe('ddd, what the file of a project says', () => {
  let daemon: RealDaemon;
  beforeAll(async () => {
    daemon = await bootShop('plugins:\n  ddd: on\n');
  });
  afterAll(async () => await daemon?.dispose());

  it('tells no file once, then a file that cannot be read once, then nothing more after a triage or a plan', async () => {
    const { wish, triage, plan } = steps(daemon);
    const NONE = 'This project names no contexts';
    const first = await wish();
    const told = [(await triage(first)).out, (await plan(first)).out];
    expect(told[0]).toContain(NONE);
    expect(told[1]).not.toContain(NONE);

    writeFileSync(join(dirname(daemon.home), 'shop', 'CONTEXTS.yaml'), 'contexts: [Orders\n');
    const second = await wish('Opening Hours', 'Show when the shop is open.');
    const afterBroken = [(await triage(second)).out, (await plan(second)).out];
    expect(afterBroken[0]).toContain('CONTEXTS.yaml');
    expect(afterBroken[0]).toContain('cannot be read as YAML, so no context is known here');
    expect(afterBroken[0]).not.toContain(NONE);
    expect(afterBroken[1]).not.toContain('so no context is known here');

    const third = await wish('Gift Wrap', 'Offer gift wrap at the till.');
    const silent = [(await triage(third)).out, (await plan(third)).out];
    for (const out of silent) {
      expect(out).not.toContain(NONE);
      expect(out).not.toContain('so no context is known here');
    }
  });
});
