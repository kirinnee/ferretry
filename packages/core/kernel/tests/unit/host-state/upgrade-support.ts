import { z } from 'zod';
import { defineState } from '../../../contract/index.ts';
import { createMemoryHostFs, type MemoryHostFs } from '../../../host/state/memory-fs.ts';
import { createStatePort, type HostStatePort } from '../../../host/state/state-port.ts';
import { UpgradeTracker, type UpgradePacing, UNPACED } from '../../../host/state/upgrade.ts';
import { HOME } from './support.ts';

/** A document that gained a `label` in format 2: the one forward step makes it from the count. */
const Doc = z.strictObject({ count: z.number().int(), label: z.string() });

/** The step: pure, it checks what it reads and throws (the old shape is not kept anywhere). */
const addLabel = (old: unknown): unknown => {
  const record = old as { count?: unknown };
  if (typeof record.count !== 'number') throw new TypeError('count is not a number');
  return { count: record.count, label: `n${record.count}` };
};

export const upDoc = defineState({
  name: 'doc',
  path: 'doc.json',
  store: 'json',
  format: 2,
  schema: Doc,
  upgrade: { from: 1, run: addLabel },
});
export const upCard = defineState({
  name: 'card',
  path: 'cards/*.json',
  store: 'json',
  format: 2,
  schema: Doc,
  upgrade: { from: 1, run: addLabel },
});
export const upLog = defineState({
  name: 'log',
  path: 'log.jsonl',
  store: 'jsonl',
  format: 2,
  schema: Doc,
  upgrade: { from: 1, run: addLabel },
});
export const upJournal = defineState({
  name: 'journal',
  path: 'journals/*.jsonl',
  store: 'jsonl',
  format: 2,
  schema: Doc,
  upgrade: { from: 1, run: addLabel },
});
export const upBroken = defineState({
  name: 'broken',
  path: 'broken.json',
  store: 'json',
  format: 2,
  schema: Doc,
  // answers a shape the new schema refuses
  upgrade: { from: 1, run: () => ({ count: 'many' }) },
});
export const upThrows = defineState({
  name: 'throws',
  path: 'throws.json',
  store: 'json',
  format: 2,
  schema: Doc,
  upgrade: {
    from: 1,
    run: () => {
      throw new Error('cannot read the old shape');
    },
  },
});
export const noStep = defineState({ name: 'plain', path: 'plain.json', store: 'json', format: 2, schema: Doc });

export const upFiles = [upDoc, upCard, upLog, upJournal, upBroken, upThrows, noStep] as const;

export interface UpgradeWorld {
  readonly fs: MemoryHostFs;
  readonly port: HostStatePort;
  readonly tracker: UpgradeTracker;
  readonly path: (relative: string) => string;
  /** Slices the journal runner reported, in ms. */
  readonly slices: number[];
}

/** A pacing the test opens one slice at a time: every `begin` waits for `open()`. */
export function gatedPacing(): UpgradePacing & { readonly open: () => void; readonly waiting: () => number } {
  const queue: (() => void)[] = [];
  return {
    begin: () =>
      new Promise<void>(release => {
        queue.push(release);
      }),
    end: () => undefined,
    nowMs: UNPACED.nowMs,
    open: () => queue.shift()?.(),
    waiting: () => queue.length,
  };
}

export function upgradeWorld(
  over: { readonly fs?: MemoryHostFs; readonly pacing?: UpgradePacing; readonly tracker?: UpgradeTracker } = {},
): UpgradeWorld {
  const fs = over.fs ?? createMemoryHostFs();
  const tracker = over.tracker ?? new UpgradeTracker();
  const slices: number[] = [];
  const port = createStatePort({
    home: HOME,
    pluginId: 'demo',
    files: upFiles,
    fs,
    upgrade: { tracker, pacing: over.pacing ?? UNPACED, slice: ms => void slices.push(ms) },
  });
  return { fs, port, tracker, slices, path: relative => `${HOME}/state/demo/${relative}` };
}

/** Lets the background upgrade finish: the loop turns until no file is being upgraded. */
export async function settle(world: Pick<UpgradeWorld, 'tracker'>): Promise<void> {
  for (let turn = 0; turn < 10_000 && world.tracker.running.size > 0; turn += 1)
    await new Promise<void>(release => setImmediate(release));
  if (world.tracker.running.size > 0) throw new Error('the upgrade did not finish');
}

/** `lines` records of the previous format, one per line. */
export const oldJournal = (lines: number): string =>
  Array.from({ length: lines }, (_, index) => JSON.stringify({ format: 1, count: index })).join('\n') + '\n';
