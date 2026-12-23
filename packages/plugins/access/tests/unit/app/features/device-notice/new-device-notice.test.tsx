import '../../../../support/app/dom.ts';
import { describe, expect, it, setSystemTime } from 'bun:test';
import { InstantSchema } from '@ferretry/std';
import { NeedsBoard, useNeedsTotal, type ViewPlace } from '@ferretry/app';
import { WithViewPlace } from '@ferretry/app/testing';
import { useState } from 'react';
import { FULL_DEVICE_GRANTS } from '@ferretry/core-gate/contract';
import type { PairedDevice, PairedDevicesView } from '../../../../../contract/index.ts';
import {
  announceDevicesLooked,
  type DevicesLookedStorage,
  devicesLookedKey,
} from '../../../../../app/features/device-notice/devices-looked.ts';
import {
  NEW_DEVICE_REFRESH_MS,
  type NewDeviceNoticeClients,
  NewDeviceNotices,
  type NewDeviceSchedule,
} from '../../../../../app/features/device-notice/new-device-notice.tsx';
import type { PairingClient } from '../../../../../app/features/settings/add-device-api.ts';
import { type DaemonConnectionRecord, daemonConnection } from '../../../../../app/shell-pairing.ts';
import { interact, mount, must } from '../../../../support/app/dom.ts';
import { runAsync } from '../../../../support/app/react.ts';
import { settleUntil } from '../../../../support/app/settle.ts';

const NOW = Date.parse('2026-10-13T12:00:00.000Z');
const now = () => NOW;
const MINUTE = 60_000;
const ago = (ms: number): string => new Date(NOW - ms).toISOString();

const record = (daemonId: string, daemonName?: string): DaemonConnectionRecord => ({
  ...daemonConnection({
    daemonId,
    baseUrl: `https://${daemonId}.example.test`,
    deviceId: `fy_device_id_${daemonId.padEnd(22, '0')}`,
    ...(daemonName === undefined ? {} : { daemonName }),
  }),
  pairedAt: 0,
  lastSelectedAt: 0,
});
const alpha = record('alpha', 'workstation');
const beta = record('beta');

/** A device id the real schema accepts, from a short readable key. */
const did = (key: string): string => `fy_device_id_${key.padEnd(22, '0')}`;

const device = (key: string, createdAt: string, name = key): PairedDevice => ({
  id: did(key),
  name,
  platform: 'browser',
  createdAt: InstantSchema.parse(createdAt),
  lastSeenAt: InstantSchema.parse(createdAt),
  idleExpiresAt: InstantSchema.parse(createdAt),
  grants: FULL_DEVICE_GRANTS,
});

const memory = (
  seed: Record<string, string> = {},
): DevicesLookedStorage & { readonly entries: Map<string, string> } => {
  const entries = new Map(Object.entries(seed));
  return {
    entries,
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => void entries.set(key, value),
  };
};

interface Machine {
  view: PairedDevicesView;
  failRevoke?: boolean;
  /** A removal waits for this before the machine answers. */
  hold?: Promise<void>;
  readonly revoked: string[];
  readonly reads: { count: number };
}

/** A pool whose machines answer from a table, and record every removal. */
const pool = (machines: Record<string, Machine | 'unreachable' | 'refused'>): NewDeviceNoticeClients => ({
  client: async connection => {
    const machine = machines[String(connection.daemonId)];
    if (machine === 'refused')
      throw Object.assign(new Error('this device may not read the device list'), { status: 403 });
    if (machine === undefined || machine === 'unreachable') throw new Error('unreachable');
    const client: PairingClient = {
      request: (async (path: string, _schema: unknown, init?: RequestInit) => {
        if (init?.method === 'DELETE') {
          const id = decodeURIComponent(path.split('/').at(-1) ?? '');
          await machine.hold;
          if (machine.failRevoke) throw new Error('The machine refused.');
          machine.revoked.push(id);
          machine.view = { ...machine.view, devices: machine.view.devices.filter(entry => entry.id !== id) };
          return machine.view;
        }
        machine.reads.count += 1;
        return machine.view;
      }) as PairingClient['request'],
    };
    return client;
  },
});

const machine = (devices: PairedDevice[], thisDeviceId = did('me')): Machine => ({
  view: { devices, hostLocal: false, thisDeviceId, mayWiden: FULL_DEVICE_GRANTS },
  revoked: [],
  reads: { count: 0 },
});

const until = async (ready: () => boolean, what: string): Promise<void> => {
  await settleUntil(ready, what, runAsync);
};

/** A schedule the test fires by hand: no real timer, so a loaded runner cannot outrun it. */
const manualSchedule = () => {
  const reads = new Set<() => void>();
  const schedule: NewDeviceSchedule = read => {
    reads.add(read);
    return () => reads.delete(read);
  };
  return {
    schedule,
    fire: () => {
      for (const read of reads) read();
    },
    armed: () => reads.size,
  };
};

const DAY = 24 * 60 * MINUTE;
/** Storage that has already seen these devices on alpha. */
const seenAlpha = (...keys: string[]): Record<string, string> => ({
  [devicesLookedKey(alpha.daemonId)]: JSON.stringify(keys.map(did).toSorted()),
});
const storedAlpha = (storage: { readonly entries: Map<string, string> }): unknown =>
  JSON.parse(storage.entries.get(devicesLookedKey(alpha.daemonId)) ?? 'null');

describe('the new-device notice', () => {
  it('seeds the first look without announcing devices that were already there', async () => {
    const storage = memory();
    const alphaMachine = machine([device('old', ago(3 * DAY)), device('me', ago(MINUTE))]);
    const shown = await mount(
      <NewDeviceNotices connections={[alpha]} clients={pool({ alpha: alphaMachine })} storage={storage} now={now} />,
    );
    await until(() => storage.entries.size === 1, 'the first look to be remembered');
    expect(storedAlpha(storage)).toEqual([did('old')]);
    expect(shown.container.querySelector('[data-new-device]')).toBeNull();
    await shown.unmount();
  });

  it('on a first look, still announces a device paired within a day of the newest, whatever this clock says', async () => {
    // This browser's clock is a year ahead, and nothing is stored. The daemon's own createdAt values
    // are all that decide: the stranger paired an hour before this browser is news; the old one is not.
    const skewed = () => NOW + 365 * DAY;
    const storage = memory();
    const alphaMachine = machine([
      device('old', ago(3 * DAY)),
      device('stranger', ago(60 * MINUTE), 'iPad'),
      device('me', ago(MINUTE)),
    ]);
    const shown = await mount(
      <NewDeviceNotices connections={[alpha]} clients={pool({ alpha: alphaMachine })} storage={storage} now={skewed} />,
    );
    await until(() => shown.container.querySelector('[data-new-device]') !== null, 'the first-look notice');
    const notices = [...shown.container.querySelectorAll('[data-new-device]')];
    expect(notices.map(notice => notice.getAttribute('data-new-device'))).toEqual([did('stranger')]);
    expect(storedAlpha(storage)).toEqual([did('old')]);
    await shown.unmount();
  });

  it('ignores a look announced before the list was ever read', async () => {
    const storage = memory(seenAlpha());
    const shown = await mount(
      <NewDeviceNotices connections={[alpha]} clients={pool({ alpha: 'unreachable' })} storage={storage} now={now} />,
    );
    await interact(() => announceDevicesLooked(alpha.daemonId, [did('phone')]));
    expect(storedAlpha(storage)).toEqual([]);
    await shown.unmount();
  });

  it('announces a device paired later in the same visit as the first look', async () => {
    const timer = manualSchedule();
    const storage = memory();
    const alphaMachine = machine([device('old', ago(10 * MINUTE))]);
    const shown = await mount(
      <NewDeviceNotices
        connections={[alpha]}
        clients={pool({ alpha: alphaMachine })}
        storage={storage}
        now={now}
        schedule={timer.schedule}
      />,
    );
    await until(() => storage.entries.size === 1, 'the first look to be remembered');
    // Its createdAt is a week in the past: a re-read finds a new ID, and no clock is consulted.
    alphaMachine.view = { ...alphaMachine.view, devices: [device('phone', ago(7 * DAY))] };
    timer.fire();
    await until(() => shown.container.querySelector('[data-new-device]') !== null, 'the notice after a re-read');
    await shown.unmount();
  });

  it('names a device paired since this browser last looked, never this device itself', async () => {
    const alphaMachine = machine([
      device('old', ago(60 * MINUTE)),
      device('me', ago(MINUTE)),
      device('phone', ago(5 * MINUTE), 'Pixel 8'),
    ]);
    const shown = await mount(
      <NewDeviceNotices
        connections={[alpha]}
        clients={pool({ alpha: alphaMachine })}
        storage={memory(seenAlpha('old'))}
        now={now}
      />,
    );
    await until(() => shown.container.querySelector('[data-new-device]') !== null, 'the notice');
    const notices = [...shown.container.querySelectorAll('[data-new-device]')];
    expect(notices.map(notice => notice.getAttribute('data-new-device'))).toEqual([did('phone')]);
    expect(shown.container.querySelector('.fy-need')?.textContent).toContain('Pixel 8 was added');
    expect(shown.container.querySelector('.fy-need')?.textContent).toContain('Paired 5 minutes ago.');
    expect([...shown.container.querySelectorAll('.fy-need button')].map(button => button.textContent)).toEqual([
      'That was me',
      'Remove it',
    ]);
    await shown.unmount();
  });

  it('“That was me” on the last one marks this machine looked', async () => {
    const storage = memory(seenAlpha());
    const alphaMachine = machine([device('phone', ago(5 * MINUTE))]);
    const shown = await mount(
      <NewDeviceNotices connections={[alpha]} clients={pool({ alpha: alphaMachine })} storage={storage} now={now} />,
    );
    await until(() => shown.container.querySelector('[data-new-device]') !== null, 'the notice');
    await interact(() =>
      must(shown.container.querySelector<HTMLButtonElement>('[data-new-device-mine]'), 'mine').click(),
    );
    expect(shown.container.querySelector('[data-new-device]')).toBeNull();
    expect(storedAlpha(storage)).toEqual([did('phone')]);
    await shown.unmount();
  });

  it('“That was me” with others still unanswered hides only that one', async () => {
    const storage = memory(seenAlpha());
    const alphaMachine = machine([device('phone', ago(5 * MINUTE)), device('tablet', ago(2 * MINUTE))]);
    const shown = await mount(
      <NewDeviceNotices connections={[alpha]} clients={pool({ alpha: alphaMachine })} storage={storage} now={now} />,
    );
    await until(() => shown.container.querySelectorAll('[data-new-device]').length === 2, 'two notices');
    await interact(() =>
      must(
        shown.container.querySelector<HTMLButtonElement>(`[data-new-device-mine="${did('tablet')}"]`),
        'mine',
      ).click(),
    );
    const left = [...shown.container.querySelectorAll('[data-new-device]')].map(n => n.getAttribute('data-new-device'));
    expect(left).toEqual([did('phone')]);
    expect(storedAlpha(storage)).toEqual([did('tablet')]);
    await shown.unmount();
  });

  it('“Remove it” removes the device in one tap and confirms the result', async () => {
    const storage = memory(seenAlpha('gone'));
    const alphaMachine = machine([device('me', ago(60 * MINUTE)), device('phone', ago(5 * MINUTE), 'Pixel 8')]);
    const shown = await mount(
      <NewDeviceNotices connections={[alpha]} clients={pool({ alpha: alphaMachine })} storage={storage} now={now} />,
    );
    await until(
      () => shown.container.querySelector<HTMLButtonElement>('[data-new-device-remove]')?.disabled === false,
      'the remove control',
    );
    await interact(() =>
      must(shown.container.querySelector<HTMLButtonElement>('[data-new-device-remove]'), 'remove').click(),
    );
    await until(() => alphaMachine.revoked.length === 1, 'the removal');
    await until(() => shown.container.querySelector('[data-new-device]') === null, 'the line to go');
    expect(alphaMachine.revoked).toEqual([did('phone')]);
    // Ids the list no longer has are dropped, so the stored set stays bounded by the devices that exist.
    expect(storedAlpha(storage)).toEqual([]);
    await shown.unmount();
  });

  it('B5-24 “Remove it” shows it is working while the machine answers, and a second press removes once', async () => {
    let release: () => void = () => {};
    const hold = new Promise<void>(resolve => (release = resolve));
    const alphaMachine = { ...machine([device('phone', ago(5 * MINUTE), 'Pixel 8')]), hold };
    const shown = await mount(
      <NewDeviceNotices
        connections={[alpha]}
        clients={pool({ alpha: alphaMachine })}
        storage={memory(seenAlpha())}
        now={now}
      />,
    );
    await until(
      () => shown.container.querySelector<HTMLButtonElement>('[data-new-device-remove]')?.disabled === false,
      'the remove control',
    );
    const remove = must(shown.container.querySelector<HTMLButtonElement>('[data-new-device-remove]'), 'remove');
    await interact(() => remove.click());
    expect(remove.getAttribute('aria-busy')).toBe('true');
    expect(remove.getAttribute('aria-disabled')).toBe('true');
    expect(remove.textContent).toBe('Removing…');
    await interact(() => remove.click());
    await runAsync(async () => {
      release();
      await hold;
    });
    await until(() => alphaMachine.revoked.length === 1, 'the removal');
    expect(alphaMachine.revoked).toEqual([did('phone')]);
    await shown.unmount();
  });

  it('removing one of two keeps the other announced', async () => {
    const storage = memory(seenAlpha());
    const alphaMachine = machine([device('phone', ago(5 * MINUTE)), device('tablet', ago(2 * MINUTE))]);
    const shown = await mount(
      <NewDeviceNotices connections={[alpha]} clients={pool({ alpha: alphaMachine })} storage={storage} now={now} />,
    );
    await until(
      () => shown.container.querySelector<HTMLButtonElement>('[data-new-device-remove]')?.disabled === false,
      'the remove control',
    );
    await interact(() =>
      must(
        shown.container.querySelector<HTMLButtonElement>(`[data-new-device-remove="${did('tablet')}"]`),
        'remove',
      ).click(),
    );
    await until(() => alphaMachine.revoked.length === 1, 'the removal');
    const left = [...shown.container.querySelectorAll('[data-new-device]')].map(n => n.getAttribute('data-new-device'));
    expect(left).toEqual([did('phone')]);
    expect(storedAlpha(storage)).toEqual([]);
    await shown.unmount();
  });

  it('says when a removal failed and keeps the notice', async () => {
    const alphaMachine = { ...machine([device('phone', ago(5 * MINUTE), 'Pixel 8')]), failRevoke: true };
    const shown = await mount(
      <NewDeviceNotices
        connections={[alpha]}
        clients={pool({ alpha: alphaMachine })}
        storage={memory(seenAlpha())}
        now={now}
      />,
    );
    await until(
      () => shown.container.querySelector<HTMLButtonElement>('[data-new-device-remove]')?.disabled === false,
      'the remove control',
    );
    await interact(() =>
      must(shown.container.querySelector<HTMLButtonElement>('[data-new-device-remove]'), 'remove').click(),
    );
    await until(() => shown.container.querySelector('[data-new-device-failure]') !== null, 'the failure');
    expect(shown.container.querySelector('[data-new-device-failure]')?.textContent).toBe(
      'Pixel 8 could not be removed: The machine refused.',
    );
    expect(shown.container.querySelector('[data-new-device]')).not.toBeNull();
    // Answering it clears the failure along with the notice.
    await interact(() =>
      must(shown.container.querySelector<HTMLButtonElement>('[data-new-device-mine]'), 'mine').click(),
    );
    expect(shown.container.querySelector('[data-new-device]')).toBeNull();
    await shown.unmount();
  });

  it('hides only the devices Security actually showed, and leaves other machines alone', async () => {
    const storage = memory({ ...seenAlpha(), [devicesLookedKey(beta.daemonId)]: '[]' });
    const shown = await mount(
      <NewDeviceNotices
        connections={[alpha, beta]}
        clients={pool({
          alpha: machine([device('phone', ago(5 * MINUTE)), device('stranger', ago(6 * MINUTE))]),
          beta: machine([device('laptop', ago(5 * MINUTE))]),
        })}
        storage={storage}
        now={now}
      />,
    );
    await until(() => shown.container.querySelectorAll('[data-new-device]').length === 3, 'every notice');
    // A look that showed nothing marks nothing; one that showed the phone's pairing — and an id the
    // notice never read — marks the phone alone. The stranger, whose pairing was not shown, stays news.
    await interact(() => announceDevicesLooked(alpha.daemonId, []));
    expect(shown.container.querySelectorAll('[data-new-device]')).toHaveLength(3);
    await interact(() => announceDevicesLooked(alpha.daemonId, [did('phone'), did('never-listed')]));
    const left = [...shown.container.querySelectorAll('[data-new-device]')].map(n => n.getAttribute('data-new-device'));
    expect(left).toEqual([did('stranger'), did('laptop')]);
    expect(storedAlpha(storage)).toEqual([did('phone')]);
    await shown.unmount();
  });

  it('works without storage, says nothing for an unreachable machine, and reads again on a timer', async () => {
    const alphaMachine = machine([]);
    const timer = manualSchedule();
    // Storage that refuses every read and write: the instant lives only in the notice itself. The
    // refused write is also the signal that the first answer was applied — never a page-wide event,
    // which an earlier file in the same process may have left a replaced `window` behind for.
    let seedAttempts = 0;
    const refusing: DevicesLookedStorage = {
      getItem: () => {
        throw new Error('storage is off');
      },
      setItem: () => {
        seedAttempts += 1;
        throw new Error('storage is off');
      },
    };
    const shown = await mount(
      <NewDeviceNotices
        connections={[alpha, beta]}
        clients={pool({ alpha: alphaMachine, beta: 'unreachable' })}
        storage={refusing}
        now={now}
        schedule={timer.schedule}
      />,
    );
    await until(() => seedAttempts === 1, 'the first look to be seeded');
    expect(shown.container.querySelector('[data-new-device]')).toBeNull();
    // A device paired after this page first looked is news even with no storage at all.
    alphaMachine.view = { ...alphaMachine.view, devices: [device('phone', new Date(NOW + MINUTE).toISOString())] };
    timer.fire();
    await until(() => shown.container.querySelector('[data-new-device]') !== null, 'the notice after a re-read');
    await shown.unmount();
    expect(timer.armed()).toBe(0);
  });

  it('drops an answer that arrives after it was closed, and renders nothing with no machines', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const alphaMachine = machine([device('phone', ago(MINUTE))]);
    const slow: NewDeviceNoticeClients = {
      client: async connection => {
        await gate;
        return await pool({ alpha: alphaMachine }).client(connection);
      },
    };
    const storage = memory();
    const shown = await mount(<NewDeviceNotices connections={[alpha]} clients={slow} storage={storage} now={now} />);
    await shown.render(<NewDeviceNotices connections={[]} clients={slow} storage={storage} now={now} />);
    expect(shown.container.querySelector('[data-new-device-notices]')).toBeNull();
    await runAsync(async () => {
      release();
      await gate;
    });
    await until(() => alphaMachine.reads.count === 1, 'the late read');
    expect(storage.entries.size).toBe(0);
    await shown.unmount();
  });

  it('reads nothing but the device list, and removes only through it', async () => {
    const requests: string[] = [];
    const alphaMachine = machine([device('phone', ago(5 * MINUTE))]);
    const inner = pool({ alpha: alphaMachine });
    const recording: NewDeviceNoticeClients = {
      client: async connection => {
        const client = await inner.client(connection);
        return {
          request: (async (path: string, schema: unknown, init?: RequestInit) => {
            requests.push(`${init?.method ?? 'GET'} ${path}`);
            return await client.request(path, schema as never, init);
          }) as PairingClient['request'],
        };
      },
    };
    const shown = await mount(
      <NewDeviceNotices connections={[alpha]} clients={recording} storage={memory(seenAlpha())} now={now} />,
    );
    await until(
      () => shown.container.querySelector<HTMLButtonElement>('[data-new-device-remove]')?.disabled === false,
      'the remove control',
    );
    await interact(() =>
      must(shown.container.querySelector<HTMLButtonElement>('[data-new-device-remove]'), 'remove').click(),
    );
    await until(() => requests.length === 2, 'the removal');
    expect(requests).toEqual(['GET /v1/pair/devices', `DELETE /v1/pair/devices/${did('phone')}`]);
    await shown.unmount();
  });

  // The owner's 2026-11-18 report: this notice sits above every page, so an un-quiet read of a step-up-gated list popped
  // "Confirm it's you" right after pairing, at a device that had pressed nothing and held no passkey yet.
  it('reads the device list quietly, so a step-up the machine wants never opens a prompt by itself', async () => {
    const inits: (RequestInit & { readonly quiet?: boolean; readonly pressed?: boolean })[] = [];
    const inner = pool({ alpha: machine([device('phone', ago(5 * MINUTE))]) });
    const recording: NewDeviceNoticeClients = {
      client: async connection => {
        const client = await inner.client(connection);
        return {
          request: (async (path: string, schema: unknown, init?: RequestInit) => {
            inits.push(init ?? {});
            return await client.request(path, schema as never, init);
          }) as PairingClient['request'],
        };
      },
    };
    const shown = await mount(
      <NewDeviceNotices connections={[alpha]} clients={recording} storage={memory(seenAlpha())} now={now} />,
    );
    await until(() => inits.length > 0, 'the first read');
    expect(inits[0]?.quiet).toBe(true);
    expect(inits[0]?.pressed).toBeUndefined();
    await shown.unmount();
  });

  it('uses the browser store and clock by default', async () => {
    const shown = await mount(<NewDeviceNotices connections={[alpha]} clients={pool({ alpha: 'unreachable' })} />);
    expect(shown.container.querySelector('[data-new-device]')).toBeNull();
    await shown.unmount();
  });
});

describe('the default refresh schedule', () => {
  it('reads again every five minutes and stops when the notice goes away', async () => {
    const realSetInterval = globalThis.setInterval;
    const realClearInterval = globalThis.clearInterval;
    const armed: Array<{ readonly ms: number | undefined; readonly id: number }> = [];
    const cleared: unknown[] = [];
    globalThis.setInterval = ((_read: () => void, ms?: number) => {
      const id = armed.length + 1;
      armed.push({ ms, id });
      return id;
    }) as unknown as typeof setInterval;
    globalThis.clearInterval = ((id: unknown) => void cleared.push(id)) as typeof clearInterval;
    try {
      const shown = await mount(
        <NewDeviceNotices connections={[alpha]} clients={pool({ alpha: machine([]) })} storage={undefined} now={now} />,
      );
      await shown.unmount();
      expect(armed.map(entry => entry.ms)).toEqual([NEW_DEVICE_REFRESH_MS]);
      expect(cleared).toEqual([1]);
      expect(NEW_DEVICE_REFRESH_MS).toBe(5 * 60_000);
    } finally {
      globalThis.setInterval = realSetInterval;
      globalThis.clearInterval = realClearInterval;
    }
  });
});

describe('the new-device lines on a computer’s first page', () => {
  function Count() {
    const { count, reading, failed } = useNeedsTotal();
    return (
      <>
        <p data-count>{reading ? 'reading' : String(count)}</p>
        <p data-failed>{failed.join(',')}</p>
      </>
    );
  }
  const failedOf = (shown: { readonly container: HTMLElement }): string | null | undefined =>
    shown.container.querySelector('[data-failed]')?.textContent;
  const counted = (shown: { readonly container: HTMLElement }): string | null | undefined =>
    shown.container.querySelector('[data-count]')?.textContent;
  const board = (clients: NewDeviceNoticeClients, storage: DevicesLookedStorage) => (
    <NeedsBoard>
      <Count />
      <NewDeviceNotices connections={[alpha]} clients={clients} storage={storage} now={now} />
    </NeedsBoard>
  );

  it('says it is reading until the list is read, then counts one line per device nobody has seen', async () => {
    const alphaMachine = machine([device('phone', ago(5 * MINUTE)), device('tablet', ago(2 * MINUTE))]);
    let open: () => void = () => undefined;
    const gate = new Promise<void>(resolve => (open = resolve));
    const inner = pool({ alpha: alphaMachine });
    const held: NewDeviceNoticeClients = {
      client: async connection => {
        await gate;
        return await inner.client(connection);
      },
    };
    const shown = await mount(board(held, memory(seenAlpha())));
    expect(counted(shown)).toBe('reading');
    await interact(async () => open());
    await until(() => counted(shown) === '2', 'two lines');
    expect(shown.container.querySelectorAll('.fy-need')).toHaveLength(2);
    await shown.unmount();
  });

  it('counts none when nothing is new', async () => {
    const quiet = await mount(board(pool({ alpha: machine([device('old', ago(3 * DAY))]) }), memory(seenAlpha('old'))));
    await until(() => counted(quiet) === '0', 'none');
    expect(quiet.container.querySelector('.fy-need')).toBeNull();
    expect(failedOf(quiet)).toBe('');
    await quiet.unmount();
  });

  it('says it could not check devices when the machine could not be asked, so the page never says nothing needs you', async () => {
    const unreachable = await mount(board(pool({ alpha: 'unreachable' }), memory(seenAlpha())));
    await until(() => failedOf(unreachable) === 'devices', 'the failure');
    expect(counted(unreachable)).toBe('0');
    await unreachable.unmount();
  });

  it('is not sure on an old list: the read after a good one failed, or the tab was hidden for an hour', async () => {
    const { schedule, fire } = manualSchedule();
    const inner = pool({ alpha: machine([device('old', ago(3 * DAY))]) });
    let down = false;
    let gate: Promise<void> | undefined;
    const clients: NewDeviceNoticeClients = {
      client: async connection => {
        await gate;
        if (down) throw new Error('unreachable');
        return await inner.client(connection);
      },
    };
    const storage = memory(seenAlpha('old'));
    const shown = await mount(
      <NeedsBoard>
        <Count />
        <NewDeviceNotices clients={clients} connections={[alpha]} now={now} schedule={schedule} storage={storage} />
      </NeedsBoard>,
    );
    await until(() => counted(shown) === '0', 'the first list');
    down = true;
    await interact(async () => fire());
    await until(() => failedOf(shown) === 'devices', 'the failure of the newer read');
    down = false;
    await interact(async () => fire());
    await until(() => failedOf(shown) === '', 'a good read again');
    let open: () => void = () => undefined;
    gate = new Promise<void>(resolve => (open = resolve));
    setSystemTime(new Date(Date.now() + 60 * MINUTE));
    try {
      await interact(async () => document.dispatchEvent(new Event('visibilitychange')));
      expect(counted(shown)).toBe('reading');
      open();
      await until(() => counted(shown) === '0', 'the fresh list');
    } finally {
      setSystemTime();
      await shown.unmount();
    }
  });

  it('answers none, with no failure, when the machine REFUSES this device the list', async () => {
    const refused = await mount(board(pool({ alpha: 'refused' }), memory(seenAlpha())));
    await until(() => counted(refused) === '0', 'none, refused');
    expect(failedOf(refused)).toBe('');
    await refused.unmount();
  });

  it('puts the words who, how and when under the name, with both buttons', async () => {
    const pixel = { ...device('phone', ago(20 * DAY), 'Pixel 8a'), pairedOver: 'relay' as const };
    const shown = await mount(board(pool({ alpha: machine([pixel]) }), memory(seenAlpha())));
    await until(() => counted(shown) === '1', 'one line');
    const need = shown.container.querySelector('.fy-need');
    expect(need?.textContent).toContain('Pixel 8a was added');
    expect(need?.textContent).toContain('Paired over the relay 20 days ago.');
    expect([...(need?.querySelectorAll('button') ?? [])].map(button => button.textContent)).toEqual([
      'That was me',
      'Remove it',
    ]);
    await shown.unmount();
  });
});

describe('the new-device notice when the computer comes back', () => {
  const place = (online: boolean): ViewPlace => ({
    daemon: 'alpha',
    machine: 'workstation',
    online,
    authority: () => ({ kind: 'open' }),
    authorityOf: () => ({ kind: 'open' }),
    press: act => act(),
  });
  /** A device paired during the gap: the page reads on the return, not at the next five minutes. */
  const page = () => {
    const alphaMachine = machine([device('old', ago(60 * MINUTE))]);
    const storage = memory(seenAlpha('old'));
    const state = { down: false };
    const { schedule } = manualSchedule();
    const base = pool({ alpha: alphaMachine });
    const clients: NewDeviceNoticeClients = {
      client: async connection => {
        if (state.down) throw new Error('unreachable');
        return base.client(connection);
      },
    };
    let set: (online: boolean) => void = () => undefined;
    function Page() {
      const [online, setOnline] = useState(true);
      set = setOnline;
      return (
        <WithViewPlace place={place(online)}>
          <NewDeviceNotices connections={[alpha]} clients={clients} storage={storage} now={now} schedule={schedule} />
        </WithViewPlace>
      );
    }
    return { alphaMachine, state, Page, setOnline: (online: boolean) => interact(async () => set(online)) };
  };

  it('a device paired during the gap is named on the return', async () => {
    const p = page();
    const shown = await mount(<p.Page />);
    await until(() => p.alphaMachine.reads.count === 1, 'the first read');
    p.alphaMachine.view = {
      ...p.alphaMachine.view,
      devices: [device('old', ago(60 * MINUTE)), device('phone', ago(MINUTE), 'Pixel')],
    };
    await p.setOnline(false);
    await p.setOnline(true);
    await until(() => shown.container.querySelector('[data-new-device]') !== null, 'the notice after the return');
    expect(p.alphaMachine.reads.count).toBe(2);
    await shown.unmount();
  });

  it('a normal opening and a feed that stays up read once', async () => {
    const p = page();
    const shown = await mount(<p.Page />);
    await until(() => p.alphaMachine.reads.count === 1, 'the first read');
    await p.setOnline(true);
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(p.alphaMachine.reads.count).toBe(1);
    await shown.unmount();
  });
});
