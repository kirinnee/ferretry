import { expect } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './real-daemon.ts';

/** The steps of a task whose project names its bounded contexts, shared by the file with the plugin on and the one with it off: each boots a daemon. */

export const SHOP = `contexts:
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

export const bootShop = async (plugins: string): Promise<RealDaemon> => {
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
export const steps = (daemon: RealDaemon) => {
  const ran = async (who: string, ...args: string[]) => {
    const done = await daemon.fy(who, args);
    expect(done.code, done.err).toBe(0);
    return done;
  };
  /** A task of the shop; a second one needs another title and another wish, or the daemon says that related work exists. */
  const wish = async (title = 'Delivery Day', ask = 'Show the delivery day.'): Promise<string> => {
    const flags = ['--kind', 'feature', '--ask', ask, '--ask-source', 'the owner'];
    const made = await ran('owner', 'task', 'new', title, ...flags, '--assignee', 'f1', '--json');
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
