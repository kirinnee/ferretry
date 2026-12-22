/**
 * WHICH MACHINES A COPY CAN GO TO: only machines this device has paired, never this one, never a replaced pairing; a machine that
 * cannot be chosen is shown with why; two with one name are told apart the way the app already does.
 */
import { describe, expect, it } from 'bun:test';
import type { Authority, NoReach, PairedDaemon } from '@ferretry/app';
import { fakeReachRow } from '@ferretry/app/testing';
import { configureBlock, copyMachines } from '../../../app/features/copy/copy-machines.ts';
import { DESK, HERE, LAPTOP } from '../../support/app/copy-fixtures.ts';

const paired = (daemon: string, machine: string, patch: Partial<PairedDaemon> = {}): PairedDaemon =>
  ({
    daemon,
    machine,
    deviceId: `d-${daemon}`,
    address: 'https://box.test',
    carriers: [],
    pairedAt: 10,
    ...patch,
  }) as PairedDaemon;

const row = (daemon: string, patch: { online?: boolean; locked?: boolean; auth?: Authority } = {}) => {
  const base = fakeReachRow({
    daemon,
    machine: daemon,
    client: {} as never,
    ...(patch.online === undefined ? {} : { online: patch.online }),
    ...(patch.locked === undefined ? {} : { locked: patch.locked }),
  });
  return patch.auth === undefined ? base : { ...base, authority: () => patch.auth as Authority };
};

const none = new Map<string, NoReach>();

describe('the machines a copy can go to', () => {
  it('lists only paired machines, by name, and leaves this machine out', () => {
    const list = copyMachines({
      paired: [paired(HERE, 'Laptop'), paired(DESK, 'Home Desk')],
      here: HERE,
      rows: [row(HERE), row(DESK)],
      none,
    });
    expect(list.map(m => [m.daemon, m.name, m.state.kind])).toEqual([[DESK, 'Home Desk', 'ready']]);
  });

  it('never offers a machine this device has not paired, whatever else the shell has a row for', () => {
    const list = copyMachines({ paired: [paired(HERE, 'Laptop')], here: HERE, rows: [row(HERE), row(DESK)], none });
    expect(list).toEqual([]);
  });

  it('leaves out a pairing a newer one replaced, and keeps the live one under its plain name', () => {
    const old = paired(DESK, 'Home Desk', { pairedAt: 1 });
    const live = paired(LAPTOP, 'Home Desk', { pairedAt: 2 });
    const list = copyMachines({
      paired: [paired(HERE, 'Me'), old, live],
      here: HERE,
      rows: [row(DESK), row(LAPTOP)],
      none,
    });
    expect(list.map(m => [m.daemon, m.name])).toEqual([[LAPTOP, 'Home Desk']]);
  });

  it('tells two machines with one name apart the way the rest of the app does', () => {
    const one = paired(DESK, 'Box', { address: 'https://a.test', pairedAt: 1 });
    const two = paired(LAPTOP, 'Box', { address: 'https://b.test', pairedAt: 2 });
    const list = copyMachines({
      paired: [paired(HERE, 'Me'), one, two],
      here: HERE,
      rows: [row(DESK), row(LAPTOP)],
      none,
    });
    expect(list.map(m => m.name)).toEqual(['Box (a.test)', 'Box (b.test)']);
  });

  it('shows an offline machine and says so, not choosable', () => {
    const [machine] = copyMachines({
      paired: [paired(DESK, 'Home Desk')],
      here: HERE,
      rows: [row(DESK, { online: false })],
      none,
    });
    expect(machine?.state).toEqual({ kind: 'blocked', why: 'Offline' });
  });

  it('shows a locked machine, which the row’s own press unlocks', () => {
    const [machine] = copyMachines({
      paired: [paired(DESK, 'Home Desk')],
      here: HERE,
      rows: [row(DESK, { locked: true })],
      none,
    });
    expect(machine?.state).toEqual({ kind: 'locked', why: 'Locked' });
  });

  it('shows a machine this device may not change secrets on, and says so', () => {
    const auth: Authority = { kind: 'refused', refusal: 'not-granted' };
    const [machine] = copyMachines({
      paired: [paired(DESK, 'Home Desk')],
      here: HERE,
      rows: [row(DESK, { auth })],
      none,
    });
    expect(machine?.state).toEqual({ kind: 'blocked', why: 'This device may not change secrets on Home Desk' });
  });

  it('says why a machine has no Vault row: still connecting, or the shell’s own sentence', () => {
    const reasons = new Map<string, NoReach>([
      [DESK, { waiting: true, line: 'Reaching Home Desk…' }],
      [LAPTOP, { waiting: false, line: 'Vault is off on Spare.' }],
    ]);
    const list = copyMachines({
      paired: [paired(DESK, 'Home Desk', { pairedAt: 1 }), paired(LAPTOP, 'Spare', { pairedAt: 2 })],
      here: HERE,
      rows: [],
      none: reasons,
    });
    expect(list.map(m => m.state)).toEqual([
      { kind: 'blocked', why: 'Still connecting…' },
      { kind: 'blocked', why: 'Vault is off on Spare.' },
    ]);
  });

  it('draws nothing to choose when no other machine is paired', () => {
    expect(copyMachines({ paired: [paired(HERE, 'Me')], here: HERE, rows: [row(HERE)], none })).toEqual([]);
  });
});

describe('what this device may do there', () => {
  it('is fine to press on while a passkey is still to be asked for, and blocked when refused or unreadable', () => {
    expect(configureBlock({ kind: 'open' }, 'X')).toBeUndefined();
    expect(configureBlock({ kind: 'step-up' }, 'X')).toBeUndefined();
    expect(configureBlock({ kind: 'locked' }, 'X')).toBeUndefined();
    expect(configureBlock({ kind: 'unknown' }, 'X')).toBe('Checking what this device may do…');
    expect(configureBlock({ kind: 'unreadable' }, 'X')).toContain('can’t be read');
    expect(configureBlock({ kind: 'refused', refusal: 'device-not-granted' }, 'X')).toBe(
      'This device may not change secrets on X',
    );
  });
});
