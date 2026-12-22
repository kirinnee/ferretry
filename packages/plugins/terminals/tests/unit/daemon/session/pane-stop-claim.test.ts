import { expect, test } from 'bun:test';
import { CONSOLE_WATCH_MS, ConsoleWatch } from '../../../../daemon/lib/session/console/index.ts';

test('a stop claim excludes another stop and refuses Console acquisition until released', async () => {
  const watch = new ConsoleWatch(() => 0);
  const claim = watch.claimForStop('fern');
  expect(claim).toBeDefined();
  expect(watch.claimForStop('fern')).toBeUndefined();
  expect(() => watch.read('fern')).toThrow('the ferret is restarting; try again');
  let pane = 'dying';
  const attached: string[] = [];
  await expect(
    watch.use('fern', async () => {
      attached.push(pane);
    }),
  ).rejects.toMatchObject({ code: 'pane_restarting' });
  expect(attached).toEqual([]);
  pane = 'replacement';
  claim!.release();
  claim!.release();
  await watch.use('fern', async () => {
    attached.push(pane);
  });
  expect(attached).toEqual(['replacement']);
});

test('an acquiring Console fences stops even if its lease expires during pane discovery', async () => {
  let now = 0;
  const watch = new ConsoleWatch(() => now);
  let finish!: () => void;
  const acquisition = watch.use(
    'fern',
    async () =>
      await new Promise<void>(resolve => {
        finish = resolve;
      }),
  );
  now += CONSOLE_WATCH_MS;
  expect(watch.claimForStop('fern')).toBeUndefined();
  const other = watch.claimForStop('other');
  expect(other).toBeDefined();
  other!.release();
  finish();
  await acquisition;
  expect(watch.claimForStop('fern')).toBeUndefined();
  now += CONSOLE_WATCH_MS;
  const claim = watch.claimForStop('fern');
  expect(claim).toBeDefined();
  claim!.release();
});

test('Console success and error release acquisition, but a recent read still holds the pane', async () => {
  let now = 0;
  const watch = new ConsoleWatch(() => now);
  await expect(
    watch.use('fern', async () => {
      throw new Error('pane refused');
    }),
  ).rejects.toThrow('pane refused');
  expect(watch.claimForStop('fern')).toBeUndefined();
  now += CONSOLE_WATCH_MS;
  const first = watch.claimForStop('fern')!;
  expect(first).toBeDefined();
  first.release();
  const second = watch.claimForStop('fern')!;
  first.release();
  expect(watch.claimForStop('fern')).toBeUndefined();
  second.release();
  expect(await watch.use('fern', async () => 'read')).toBe('read');
  now += CONSOLE_WATCH_MS;
  const final = watch.claimForStop('fern');
  expect(final).toBeDefined();
  final!.release();
});

test('concurrent Console acquisitions keep the stop fenced until the last reader returns', async () => {
  let now = 0;
  const watch = new ConsoleWatch(() => now);
  let finish!: () => void;
  const first = watch.use(
    'fern',
    async () =>
      await new Promise<void>(resolve => {
        finish = resolve;
      }),
  );
  await watch.use('fern', async () => {});
  now += CONSOLE_WATCH_MS;
  expect(watch.claimForStop('fern')).toBeUndefined();
  finish();
  await first;
  expect(watch.claimForStop('fern')).toBeUndefined();
  now += CONSOLE_WATCH_MS;
  const claim = watch.claimForStop('fern');
  expect(claim).toBeDefined();
  claim!.release();
});

test('the fixed deadline invalidates before Console entry and an old token cannot release a newer claim', async () => {
  let now = 0;
  const watch = new ConsoleWatch(() => now);
  const first = watch.claimForStop('fern')!;
  expect(first.valid()).toBe(true);
  now = 5_000;
  await watch.use('fern', async () => {
    expect(first.valid()).toBe(false);
  });
  now += CONSOLE_WATCH_MS;
  const second = watch.claimForStop('fern')!;
  expect(second.valid()).toBe(true);
  first.release();
  expect(watch.claimForStop('fern')).toBeUndefined();
  second.release();
  expect(second.valid()).toBe(false);
});

test('a claim is never renewed by another try, and a backwards clock invalidates it', () => {
  let now = 10_000;
  const watch = new ConsoleWatch(() => now);
  const first = watch.claimForStop('fern')!;
  now += 4_999;
  expect(watch.claimForStop('fern')).toBeUndefined();
  now += 1;
  const second = watch.claimForStop('fern')!;
  expect(first.valid()).toBe(false);
  expect(second.valid()).toBe(true);
  now = 0;
  expect(second.valid()).toBe(false);
  expect(watch.claimForStop('fern')).toBeDefined();
});
