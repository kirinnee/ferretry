import { expect, test } from 'bun:test';
import type { FerretHarness, FerretsApi, FormKey } from '@ferretry/core-ferrets/contract';
import { ferretClearPane } from '../../daemon/dialog-clear.ts';

function fixture(modern = true) {
  let launch: string | undefined = 'launch-1';
  let visible = 'the same prompt';
  let captureFails = false;
  let decline = false;
  const sent: FormKey[] = [];
  const guards: string[] = [];
  const form = {
    capture: async () => {
      if (captureFails) throw new Error('unreadable');
      return { ok: true, value: { visible, blocking: 'dialog' } };
    },
    key: async (key: FormKey) => {
      sent.push(key);
      return { ok: true, value: undefined };
    },
    ...(modern
      ? {
          keyOnly: async (key: FormKey, only: { launch: string; confirm(): Promise<boolean> }) => {
            guards.push(only.launch);
            if (only.launch !== launch || !(await only.confirm()) || decline)
              return { ok: false, error: { refused: 'confirmation_declined', reason: 'declined' } };
            sent.push(key);
            return { ok: true, value: undefined };
          },
        }
      : {}),
  };
  const pane = ferretClearPane({
    harness: async () => ({ form }) as unknown as FerretHarness,
    handle: async () => launch,
  } as unknown as FerretsApi);
  return {
    pane,
    sent,
    guards,
    setLaunch: (value: string | undefined) => {
      launch = value;
    },
    setVisible: (value: string) => {
      visible = value;
    },
    unreadable: () => {
      captureFails = true;
    },
    decline: () => {
      decline = true;
    },
  };
}

const same = (frame: { visible: string }) => frame.visible === 'the same prompt';
test('the captured frame carries the exact launch shared by conditional stop, key and restart', async () => {
  const f = fixture();
  expect((await f.pane.frame('ferret-1'))?.launch).toBe('launch-1');
  f.setLaunch(undefined);
  expect(await f.pane.frame('ferret-1')).toBeUndefined();
});

test('a modern host captures the final frame first, then runs the hold and spend checks, then types the key', async () => {
  const f = fixture();
  const order: string[] = [];
  expect(
    await f.pane.key(
      'ferret-1',
      'Enter',
      frame => {
        order.push('frame');
        return same(frame);
      },
      {
        launch: 'launch-1',
        required: true,
        confirm: async () => {
          order.push('confirm');
          return true;
        },
      },
    ),
  ).toBe(true);
  expect(order).toEqual(['frame', 'confirm']);
  expect(f.guards).toEqual(['launch-1']);
  expect(f.sent).toEqual(['Enter']);
});

test('a frame that is no longer the prompt is never confirmed, so nothing is spent', async () => {
  const f = fixture();
  f.setVisible('another prompt');
  let confirmed = false;
  expect(
    await f.pane.key('ferret-1', 'Enter', same, {
      launch: 'launch-1',
      required: true,
      confirm: async () => {
        confirmed = true;
        return true;
      },
    }),
  ).toBe(false);
  expect(confirmed).toBe(false);
});

for (const reason of ['launch changed', 'declined', 'frame changed', 'frame unreadable', 'host refused'] as const)
  test(`the modern key path presses nothing when ${reason}`, async () => {
    const f = fixture();
    if (reason === 'launch changed') f.setLaunch('launch-2');
    if (reason === 'frame changed') f.setVisible('another prompt');
    if (reason === 'frame unreadable') f.unreadable();
    if (reason === 'host refused') f.decline();
    expect(
      await f.pane.key('ferret-1', 'Enter', same, {
        launch: 'launch-1',
        required: true,
        confirm: async () => reason !== 'declined',
      }),
    ).toBe(false);
    expect(f.sent).toEqual([]);
    expect(f.guards).toEqual(['launch-1']);
  });

test('an old host never presses an owner overrule, but retains its ordinary local Yes path', async () => {
  const f = fixture(false);
  expect(
    await f.pane.key('ferret-1', 'Enter', same, { launch: 'launch-1', required: true, confirm: async () => true }),
  ).toBe(false);
  expect(f.sent).toEqual([]);
  expect(await f.pane.key('ferret-1', 'Enter', same, { launch: 'launch-1', confirm: async () => true })).toBe(true);
  expect(f.sent).toEqual(['Enter']);
});

test('the old ordinary path still respects a failed final hold check', async () => {
  const f = fixture(false);
  expect(await f.pane.key('ferret-1', 'Enter', same, { launch: 'launch-1', confirm: async () => false })).toBe(false);
  expect(f.sent).toEqual([]);
});
