import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/** AN ITEM THE OWNER PUTS OFF with the plain command and brings back, end to end and offline: the real `fy` against a real `fyd`. */
setDefaultTimeout(120_000);

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon([{ id: 'fx-reed', mode: 'auto' }], {}, { workOn: true });
});
afterAll(async () => await daemon?.dispose());

const ran = async (who: string, ...args: string[]): Promise<string> => {
  const done = await daemon.fy(who, args);
  expect([args.join(' '), done.code, done.code === 0 ? '' : done.err]).toEqual([args.join(' '), 0, '']);
  return done.out;
};
const sleepsUntil = (id: string): string | null | undefined => {
  const db = new Database(join(daemon.home, 'state/asks/asks.sqlite'), { readonly: true });
  try {
    return db
      .query<{ snoozed_until: string | null }, [number]>('SELECT snoozed_until FROM asks WHERE id = ?')
      .get(Number(id.slice(1)))?.snoozed_until;
  } finally {
    db.close();
  }
};
const ITEM = [
  'type: got-it',
  'newTopic: Paint of the door',
  'title: Paint of the door',
  'overview:',
  '  - { label: Context, text: "The shop has none now." }',
  'now: "The paint is dry.\\n\\nNothing is left to do on it."',
  'tabs: not-needed',
  'after: Nothing more.',
  '',
].join('\n');

it('fy agenda snooze puts an item off until its time, unsnooze brings it back, and its ferret may do neither', async () => {
  const path = join(daemon.home, 'paint.yaml');
  await Bun.write(path, ITEM);
  const id = /\b(A[1-9][0-9]*)\b/u.exec(await ran('fx-reed', 'agenda', 'add', '--file', path))?.[1] ?? '';
  expect(sleepsUntil(id)).toBeNull();

  const before = Date.now();
  expect(await ran('owner', 'agenda', 'snooze', id, '--for', '4h')).toContain('snoozed until');
  const until = Date.parse(sleepsUntil(id) ?? '');
  expect(until).toBeGreaterThanOrEqual(before + 4 * 3_600_000 - 60_000);
  expect(until).toBeLessThanOrEqual(Date.now() + 4 * 3_600_000 + 60_000);

  await ran('owner', 'agenda', 'unsnooze', id);
  expect(sleepsUntil(id)).toBeNull();

  for (const args of [
    ['snooze', id, '--for', '4h'],
    ['unsnooze', id],
  ])
    expect((await daemon.fy('fx-reed', ['agenda', ...args])).code).not.toBe(0);
  expect(sleepsUntil(id)).toBeNull();
});
