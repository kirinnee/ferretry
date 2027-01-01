import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { bootShop, SHOP, steps } from './support/ddd-steps.ts';
import type { RealDaemon } from './support/real-daemon.ts';

/** The steps of `ddd-real-daemon.test.ts` with the plugin off, as it arrives: not a word of it, though the project has its contexts file. */

setDefaultTimeout(120_000);

describe('ddd off, as it arrives', () => {
  let daemon: RealDaemon;
  beforeAll(async () => {
    daemon = await bootShop('plugins:\n  ddd: off\n');
    writeFileSync(join(dirname(daemon.home), 'shop', 'CONTEXTS.yaml'), SHOP);
  });
  afterAll(async () => await daemon?.dispose());

  it('says not a word after a triage, in a plan or to a page', async () => {
    const { wish, triage, plan, markdown } = steps(daemon);
    const id = await wish();
    expect((await triage(id)).out).not.toContain('context');
    expect((await plan(id)).out).not.toContain('context');
    expect(await markdown(id)).not.toContain('Also in this plan');
    expect(await markdown(id)).not.toContain('Where it stands');
    expect((await daemon.call('GET', `/v1/ddd/marks/${id}`)).status).toBe(404);
    expect((await daemon.fy('f1', ['ddd'])).code).not.toBe(0);
  });
});
