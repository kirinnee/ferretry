import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { bootShop, SHOP, steps } from './support/ddd-steps.ts';
import type { RealDaemon } from './support/real-daemon.ts';

/**
 * A TASK STANDS IN ITS BOUNDED CONTEXT (docs/ddd.md), the whole way with the real `fy` of a ferret and a real daemon: the ferret is asked for the
 * context after its triage, names it with a crossing, writes the plan, and the owner reads both in the plan. With the plugin off, as it arrives:
 * `ddd-off-real-daemon.test.ts`.
 */

setDefaultTimeout(120_000);

describe('ddd on', () => {
  let daemon: RealDaemon;
  beforeAll(async () => {
    daemon = await bootShop('plugins:\n  ddd: on\n');
  });
  afterAll(async () => await daemon?.dispose());

  it('asks for the context, puts it and its crossing into the plan and on the page, and keeps other ferrets off', async () => {
    const { ran, wish, triage, plan, markdown } = steps(daemon);
    // No file yet: the ferret that is asked to set the contexts up reads its form here.
    const none = await ran('f1', 'ddd');
    expect(none.out).toContain('contexts:\n  Orders:');
    writeFileSync(join(dirname(daemon.home), 'shop', 'CONTEXTS.yaml'), SHOP);
    expect((await ran('f1', 'ddd')).out).toContain('Orders: What a customer asked for, up to the delivery day.');

    // Which imports cross, of the files a pipe names: told, and the exit stays 0.
    const shop = join(dirname(daemon.home), 'shop');
    mkdirSync(join(shop, 'services/orders'), { recursive: true });
    writeFileSync(join(shop, 'services/orders/order.ts'), "import { rows } from '../stock/rows.ts';\n");
    const crosses = await daemon.fy('f1', ['ddd', 'check', '-'], shop, 'README.md\nservices/orders/order.ts\n');
    expect(crosses.err).toBe('');
    expect(crosses.code).toBe(0);
    expect(crosses.out).toContain(
      'services/orders/order.ts:1 Orders takes from Stock (services/stock/rows.ts): Orders does not name Stock under "uses"',
    );

    const id = await wish();
    expect((await triage(id)).out).toContain(
      `This project has the contexts Orders, Stock. Name where ${id} stands before its plan`,
    );
    const other = await daemon.fy('f2', ['ddd', 'set', id, 'Stock']);
    expect(other.code).toBe(1);
    expect(other.err).toContain(`there is no ${id} you work on`);
    await ran('f1', 'ddd', 'set', id, 'Orders', '--cross', 'Stock=needs the free amount');
    // What stands on it, asked for by the task alone: its id is no sub-verb.
    const stands = (await ran('f1', 'ddd', id)).out;
    for (const word of ['Orders', 'Stock', 'needs the free amount']) expect(stands).toContain(word);
    await plan(id);
    const stored = await markdown(id);
    expect(stored).toContain(
      '## Where it stands\n\n- Stands in Orders: What a customer asked for, up to the delivery day.\n- Crosses into Stock: needs the free amount (new)\n- Door into Stock: no door named yet\n',
    );
    // Right behind the goal, before the other sections.
    expect(stored.indexOf('## Goal')).toBeLessThan(stored.indexOf('## Where it stands'));
    expect(stored.indexOf('## Where it stands')).toBeLessThan(stored.indexOf('## Done when'));
    expect(stored).not.toContain('Also in this plan');

    // What the page of the task, and of an item about it, reads; it is the owner's and the task's own ferrets'.
    const page = await daemon.call('GET', `/v1/ddd/marks/${id}`);
    expect([page.status, (JSON.parse(page.text) as { tag: { text: string } }).tag.text]).toEqual([200, 'Orders']);
    for (const [token, status] of [
      [daemon.tokenOf('f1'), 200],
      [daemon.tokenOf('f2'), 404],
      ['nobody', 401],
    ] as const) {
      const read = await daemon.call('GET', `/v1/ddd/marks/${id}`, undefined, { authorization: `Bearer ${token}` });
      expect([token === 'nobody' ? token : 'ferret', read.status]).toEqual([
        token === 'nobody' ? token : 'ferret',
        status,
      ]);
      expect(read.text.includes('Orders')).toBe(status === 200);
    }

    // It stays inside after all: the next version of the plan takes the crossing back.
    await ran('f1', 'ddd', 'set', id, 'Orders');
    await plan(id);
    expect(await markdown(id)).toContain(
      '## Where it stands\n\n- Stays in Orders: What a customer asked for, up to the delivery day.\n',
    );
  });
});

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
