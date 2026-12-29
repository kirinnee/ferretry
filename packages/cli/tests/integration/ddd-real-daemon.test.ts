import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * A TASK STANDS IN ITS BOUNDED CONTEXT (docs/ddd.md), the whole way with the real `fy` of a ferret and a real daemon: the ferret is asked for the
 * context after its triage, names it with a crossing, writes the plan, and the owner reads both in the plan and on the task's page. With the
 * plugin off, as it arrives, the same steps say not a word of it.
 */

setDefaultTimeout(120_000);

const SHOP = `contexts:
  Orders:
    desc: What a customer asked for, up to the delivery day.
    folders: [services/orders]
  Stock:
    desc: What lies in the warehouse.
    folders: [services/stock]
`;
const SAID: Readonly<Record<string, string>> = {
  '## Done when': '- G1: the delivery day stands on the order',
  '## Built check': '- run: bun test (proves G1)',
  '## Fits with the open work': 'nothing fits: a line of its own',
};

const boot = async (plugins: string): Promise<RealDaemon> => {
  const daemon = await bootRealDaemon(
    [
      { id: 'f1', mode: 'auto', folder: 'shop' },
      { id: 'f2', mode: 'auto', folder: 'shop' },
    ],
    {},
    { workOn: `work: on\n${plugins}` },
  );
  mkdirSync(join(dirname(daemon.home), 'shop'), { recursive: true });
  return daemon;
};
const steps = (daemon: RealDaemon) => {
  const ran = async (who: string, ...args: string[]) => {
    const done = await daemon.fy(who, args);
    expect(done.code, done.err).toBe(0);
    return done;
  };
  const wish = async (): Promise<string> => {
    const flags = ['--kind', 'feature', '--ask', 'Show the delivery day.', '--ask-source', 'the owner'];
    const made = await ran('owner', 'task', 'new', 'Delivery Day', ...flags, '--assignee', 'f1', '--json');
    return (made.json as { task: { id: string } }).task.id;
  };
  const triage = async (id: string) =>
    await ran('f1', 'task', 'triage', id, '--kind', 'make', '--size', 'small', '--risk', 'low');
  const plan = async (id: string) => {
    const template = await ran('f1', 'task', 'spec', '--template', 'make');
    const file = join(mkdtempSync(join(tmpdir(), 'fy-plan-')), 'plan.md');
    const lines = template.out.split('\n');
    writeFileSync(
      file,
      lines.flatMap(line => (line.startsWith('## ') ? [line, SAID[line] ?? 'said', ''] : [line])).join('\n'),
    );
    return await ran('f1', 'task', 'spec', id, '--file', file);
  };
  const markdown = async (id: string) =>
    ((await ran('owner', 'task', 'show', id, '--json')).json as { task: { work: { spec: { markdown: string } } } }).task
      .work.spec.markdown;
  return { ran, wish, triage, plan, markdown };
};

describe('ddd on', () => {
  let daemon: RealDaemon;
  beforeAll(async () => {
    daemon = await boot('plugins:\n  ddd: on\n');
  });
  afterAll(async () => await daemon?.dispose());

  it('asks for the context, puts it and its crossing into the plan and on the page, and keeps other ferrets off', async () => {
    const { ran, wish, triage, plan, markdown } = steps(daemon);
    // No file yet: the ferret that is asked to set the contexts up reads its form here.
    const none = await ran('f1', 'ddd');
    expect(none.out).toContain('contexts:\n  Orders:');
    writeFileSync(join(dirname(daemon.home), 'shop', 'CONTEXTS.yaml'), SHOP);
    expect((await ran('f1', 'ddd')).out).toContain('Orders: What a customer asked for, up to the delivery day.');

    const id = await wish();
    expect((await triage(id)).out).toContain(
      `This project has the contexts Orders, Stock. Name where ${id} stands before its plan`,
    );
    const other = await daemon.fy('f2', ['ddd', 'set', id, 'Stock']);
    expect(other.code).toBe(1);
    expect(other.err).toContain(`there is no ${id} you work on`);
    await ran('f1', 'ddd', 'set', id, 'Orders', '--cross', 'Stock=needs the free amount');
    await plan(id);
    expect(await markdown(id)).toEndWith(
      '## Also in this plan\n\n- Stands in Orders.\n- Crosses into Stock: needs the free amount (new)\n',
    );

    const page = await daemon.call('GET', `/v1/places/task/${id}`);
    expect(page.status).toBe(200);
    expect(JSON.parse(page.text)).toMatchObject({
      tags: [{ by: 'ddd', text: 'Orders' }],
      segments: [{ by: 'ddd', title: 'Bounded context' }],
    });
    // The page's reads are the owner's: a ferret, even the one that works on it, and somebody nobody knows get nothing of it.
    for (const [token, status] of [
      [daemon.tokenOf('f1'), 403],
      ['nobody', 401],
    ] as const)
      for (const path of [`/v1/places/task/${id}`, `/v1/places/tags?on=task:${id}`]) {
        const refused = await daemon.call('GET', path, undefined, { authorization: `Bearer ${token}` });
        expect([path, refused.status]).toEqual([path, status]);
        expect(refused.text).not.toContain('Orders');
      }

    // It stays inside after all: the next version of the plan takes the crossing back.
    await ran('f1', 'ddd', 'set', id, 'Orders');
    await plan(id);
    expect(await markdown(id)).toEndWith('## Also in this plan\n\n- Stays in Orders.\n');
  });
});

describe('ddd off, as it arrives', () => {
  let daemon: RealDaemon;
  beforeAll(async () => {
    daemon = await boot('');
    writeFileSync(join(dirname(daemon.home), 'shop', 'CONTEXTS.yaml'), SHOP);
  });
  afterAll(async () => await daemon?.dispose());

  it('says not a word after a triage, in a plan or on a page', async () => {
    const { wish, triage, plan, markdown } = steps(daemon);
    const id = await wish();
    expect((await triage(id)).out).not.toContain('context');
    expect((await plan(id)).out).not.toContain('context');
    expect(await markdown(id)).not.toContain('Also in this plan');
    expect(JSON.parse((await daemon.call('GET', `/v1/places/task/${id}`)).text)).toEqual({ tags: [], segments: [] });
    expect((await daemon.fy('f1', ['ddd'])).code).not.toBe(0);
  });
});
