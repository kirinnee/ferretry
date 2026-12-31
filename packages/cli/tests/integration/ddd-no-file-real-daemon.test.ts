import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { bootShop, steps } from './support/ddd-steps.ts';
import type { RealDaemon } from './support/real-daemon.ts';

/**
 * A PROJECT WITH NO CONTEXTS FILE, with the plugin on (docs/ddd.md): a plan looks as before, and the ferret is told once, in one sentence, that the
 * project names no contexts. The file with the file there is `ddd-real-daemon.test.ts`; its own daemon makes this one a file of its own.
 */

setDefaultTimeout(120_000);

describe('ddd on, a project with no contexts file', () => {
  let daemon: RealDaemon;
  beforeAll(async () => {
    daemon = await bootShop('plugins:\n  ddd: on\n');
  });
  afterAll(async () => await daemon?.dispose());

  it('writes a plan that looks as before, with neither section, and tells the ferret once that the project names no contexts', async () => {
    const { wish, triage, plan, markdown } = steps(daemon);
    const id = await wish();
    expect((await triage(id)).out).toContain('This project names no contexts');
    // Told once: the plan's own write says nothing of it, and the plan has no section of ours, under either name.
    expect((await plan(id)).out).not.toContain('names no contexts');
    const stored = await markdown(id);
    expect(stored).not.toContain('Where it stands');
    expect(stored).not.toContain('Also in this plan');
    expect((await daemon.call('GET', `/v1/ddd/marks/${id}`)).text).toContain('"lines":[]');
  });
});
