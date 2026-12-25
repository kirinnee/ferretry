import '../../support/app/dom.ts';
import { describe, expect, it } from 'bun:test';
import { DaemonCallError, useViewPlace } from '@ferretry/app';
import { ShellContext, WithViewPlace } from '@ferretry/app/testing';
import {
  CAPABILITY_NAMES,
  type CapabilityGrants,
  type CapabilityName,
  SETTING_MOVED_CODE,
  SETTING_MOVED_SENTENCE,
} from '@ferretry/core-gate/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { InstantSchema } from '@ferretry/std';
import { type ReactNode, useState } from 'react';
import { connectionRecord } from '../../../app/daemon-scope.tsx';
import { devicesTab, grantsTab, securityLogTab, securityTab } from '../../../app/surfaces.tsx';
import { interact, mount, type Mounted } from '../../support/app/dom.ts';
import { installManualClock } from '@ferretry/app/testing';
import { runAsync } from '../../support/app/react.ts';
import { settleUntil } from '../../support/app/settle.ts';

/**
 * THE FOUR ACCESS SETTINGS PAGES (Devices, What devices may do, Security, Audit log) READ AGAIN BEHIND WHAT STANDS.
 * The shell redraws a tab at any time, the tab hands the surface a new client factory, and the surface reads its machine
 * again on that: it must not empty first. What the machine now says still replaces what is drawn (a right taken away
 * elsewhere, a phone paired elsewhere), a refusal and any failure nobody can name show at once, a failure that is clearly
 * "the connection closed" keeps the page, and another machine starts from nothing.
 */

const machine = (id: string) =>
  connectionRecord({
    daemon: id,
    machine: id,
    address: `https://${id}.example.test`,
    deviceId: `device-${id}`,
    label: id,
    pairedAt: 1,
    lastSelectedAt: 1,
  } as never);
const ALPHA = machine('daemon-alpha');
const BETA = machine('daemon-beta');
let current = ALPHA;
/** Reads the place the way the real `useMachineOf` does, so the tab is redrawn when the place changes (the computer going away and coming back). */
const useCurrent = () => {
  useViewPlace();
  return current;
};

// ── a machine that answers by route key, whenever the test says ─────────────────────────────────────────────────────

type Answer = () => Promise<unknown>;
const world: { answers: Record<string, Answer>; calls: string[] } = { answers: {}, calls: [] };
const client = {
  call: async (route: string) => {
    world.calls.push(route);
    const answer = world.answers[route];
    if (answer === undefined) throw new Error(`no route ${route}`);
    return await answer();
  },
} as unknown as PluginClient;

const now =
  (value: unknown): Answer =>
  async () =>
    value;
const failing =
  (reason: Error): Answer =>
  async () => {
    throw reason;
  };
const closed = () => new DaemonCallError(0, 'carrier_outage', 'The connection closed.', undefined, true);
const refused = () => new DaemonCallError(403, 'forbidden', 'This device may not read that.');
/** The close the daemon ends a session with when it does not accept this device: status 0 like an outage, but an ANSWER. */
const deviceRefused = () => new DaemonCallError(0, 'device_refused', 'This machine does not accept this device.');
const unnamed = () => new Error('something nobody named');
/** Every route of `answers` held until the test lets go; letting go answers each with what `answers` would have. */
const holdAll = (answers: Record<string, Answer>) => {
  const gates = Object.entries(answers).map(([route, answer]) => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    return {
      route,
      release,
      answer: (async () => {
        await gate;
        return await answer();
      }) as Answer,
    };
  });
  return {
    answers: Object.fromEntries(gates.map(gate => [gate.route, gate.answer])) as Record<string, Answer>,
    release: () => {
      for (const gate of gates) gate.release();
    },
  };
};
const held = () => {
  let release: (value: unknown) => void = () => undefined;
  let fail: (reason: Error) => void = () => undefined;
  const promise = new Promise<unknown>((resolve, reject) => {
    release = resolve;
    fail = reject;
  });
  return { answer: (async () => await promise) as Answer, release, fail };
};

// ── what each machine says ──────────────────────────────────────────────────────────────────────────────────────────

const grantsOf = (held: Partial<Record<CapabilityName, boolean>> = {}) =>
  Object.fromEntries(
    CAPABILITY_NAMES.map(capability => [capability, { use: held[capability] ?? false, configure: false }]),
  ) as CapabilityGrants;
const device = (id: string, name: string) => ({
  id: `fy_device_id_${id.repeat(22)}`,
  name,
  platform: 'browser',
  createdAt: InstantSchema.parse('2026-08-01T09:00:00.000Z'),
  lastSeenAt: InstantSchema.parse('2026-08-03T11:00:00.000Z'),
  idleExpiresAt: InstantSchema.parse('2026-12-31T00:00:00.000Z'),
  grants: grantsOf(),
});
const THIS = device('c', 'Work laptop');
const PHONE = device('d', 'Pixel 8');
const devicesView = (...devices: ReturnType<typeof device>[]) => ({
  devices,
  hostLocal: true,
  thisDeviceId: THIS.id,
  mayWiden: grantsOf({ fleet: true }),
});
const grantsView = (fleetUse: boolean) => ({
  capabilities: CAPABILITY_NAMES.map(capability => ({
    capability,
    use: capability === 'fleet' ? fleetUse : true,
    configure: true,
    granted: { use: capability === 'fleet' ? fleetUse : true, configure: true },
    useRefusal: 'granted',
    configureRefusal: 'granted',
    origin: 'default',
    mayGrant: true,
  })),
  governed: true,
  hostLocal: false,
  steppedUp: false,
});
const passkey = (id: string) => ({
  id,
  origin: 'https://ferretry.example.test',
  createdAt: '2025-12-20T18:22:00.000Z',
});
const passkeysView = (...ids: string[]) => ({ passkeys: ids.map(passkey), registration: 'confirm-existing' });
const SETTINGS = {
  settings: {
    stepUpWindowMinutes: 15,
    deviceKeyRotationDays: 30,
    unlockOnOpen: true,
    stepUpOnActions: false,
    unlockValidityHours: 8,
    idleExpiryDays: 30,
  },
  source: 'defaults',
  mayWiden: false,
  widenCommand: 'fy daemon security set',
};
const entry = (event: string) => ({
  at: '2026-10-13T11:55:00.000Z',
  event,
  actor: { kind: 'host' },
  outcome: 'succeeded',
});
const auditView = (...events: string[]) => ({
  records: events.map(entry),
  kept: events.map(entry),
  keptTotal: events.length,
  unreadable: 0,
});

// ── the page, drawn the way the shell draws it: a host that redraws the tab on demand ───────────────────────────────

let redraw: () => void = () => undefined;
function Redrawn({ children }: { readonly children: () => ReactNode }) {
  const [, again] = useState(0);
  redraw = () => again(count => count + 1);
  return <>{children()}</>;
}

let setOnline: (online: boolean) => void = () => undefined;
let setLocked: (locked: boolean) => void = () => undefined;
/** The shell's own set of locked machines, as far as the pages ask it (`useLockedDaemons`). */
const lockedSet = { ids: [] as readonly string[], listeners: new Set<() => void>() };
const fakeShell = {
  plan: { panels: () => [] },
  runtime: {
    passkey: () => undefined,
    lockedDaemons: () => lockedSet.ids,
    subscribe: (listener: () => void) => {
      lockedSet.listeners.add(listener);
      return () => lockedSet.listeners.delete(listener);
    },
  },
};
function Place({ children }: { readonly children: () => ReactNode }) {
  const [online, set] = useState(true);
  setOnline = set;
  setLocked = locked => {
    lockedSet.ids = locked ? ['daemon-alpha'] : [];
    for (const listener of lockedSet.listeners) listener();
  };
  const place = { daemon: 'daemon-alpha', machine: 'daemon-alpha', online, authority: () => ({ kind: 'open' }) };
  return (
    <ShellContext.Provider value={fakeShell as never}>
      <WithViewPlace place={place as never}>{children()}</WithViewPlace>
    </ShellContext.Provider>
  );
}

const typeInto = (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
};

interface Page {
  readonly name: string;
  readonly Tab: () => ReactNode;
  /** What the machine answers: the first set, and one where something changed elsewhere. */
  readonly first: Record<string, Answer>;
  readonly changed: Record<string, Answer>;
  /** What a person is told apart by on the page: it differs between the two answers. */
  readonly shown: (container: HTMLElement) => string;
  readonly ready: (container: HTMLElement) => boolean;
  /** Something typed or opened that no answer of the machine may undo; `kept` says it is still there. */
  readonly touch: (container: HTMLElement) => Promise<void>;
  readonly kept: (container: HTMLElement) => boolean;
}

const all = (container: HTMLElement, selector: string) => Array.from(container.querySelectorAll(selector));
const attrs = (container: HTMLElement, selector: string, name: string) =>
  all(container, selector)
    .map(node => node.getAttribute(name))
    .filter(value => value !== null)
    .join(',');

const DEVICES: Page = {
  name: 'Devices',
  Tab: devicesTab(client, useCurrent),
  first: {
    'GET /v1/pair/devices': now(devicesView(THIS)),
    'GET /v1/hosts': now({ hosts: [] }),
  },
  changed: {
    'GET /v1/pair/devices': now(devicesView(THIS, PHONE)),
    'GET /v1/hosts': now({ hosts: [] }),
  },
  shown: container => attrs(container, '[data-device-capabilities]', 'data-device-capabilities'),
  ready: container => container.querySelector('[data-add-device-surface]') !== null,
  touch: async container => {
    const details = container.querySelector('[data-device-capabilities]') as HTMLDetailsElement;
    await interact(async () => {
      details.open = true;
    });
  },
  kept: container =>
    (container.querySelector('[data-device-capabilities]') as HTMLDetailsElement | null)?.open === true,
};
const GRANTS: Page = {
  name: 'What devices may do',
  Tab: grantsTab(client, useCurrent),
  first: { 'GET /v1/grants': now(grantsView(true)) },
  changed: { 'GET /v1/grants': now(grantsView(false)) },
  shown: container =>
    attrs(container, '[data-grant-axis="fleet.use"] [role="switch"], [data-grant-axis="fleet.use"]', 'aria-checked'),
  ready: container => container.querySelector('[data-grant-surface]') !== null,
  touch: async container => {
    const open = container.querySelector('[data-grant-one-way]') as HTMLDetailsElement | null;
    if (open === null) return;
    await interact(async () => {
      open.open = true;
    });
  },
  kept: container => {
    const open = container.querySelector('[data-grant-one-way]') as HTMLDetailsElement | null;
    return open === null || open.open === true;
  },
};
const SECURITY: Page = {
  name: 'Security',
  Tab: securityTab(client, useCurrent),
  first: { 'GET /v1/passkeys': now(passkeysView('QUJD')), 'GET /v1/security': now(SETTINGS) },
  changed: { 'GET /v1/passkeys': now(passkeysView('QUJD', 'REVG')), 'GET /v1/security': now(SETTINGS) },
  shown: container => attrs(container, '[data-security-passkey]', 'data-security-passkey'),
  ready: container =>
    container.querySelector('[data-security-card]') !== null &&
    container.querySelector('[data-security-settings]') !== null,
  touch: async container => {
    const input = container.querySelector('[data-security-input="idleExpiryDays"]') as HTMLInputElement;
    await interact(async () => typeInto(input, '20'));
  },
  kept: container =>
    (container.querySelector('[data-security-input="idleExpiryDays"]') as HTMLInputElement | null)?.value === '20',
};
const AUDIT: Page = {
  name: 'Audit log',
  Tab: securityLogTab(client, useCurrent),
  first: { 'GET /v1/audit': now(auditView('device.paired')) },
  changed: { 'GET /v1/audit': now(auditView('device.paired', 'device.revoked')) },
  shown: container => attrs(container, '[data-security-log-event]', 'data-security-log-event'),
  ready: container => container.querySelector('[data-security-log-panel]') !== null,
  touch: async () => undefined,
  kept: () => true,
};

const open = async (page: Page, answers: Record<string, Answer> = page.first): Promise<Mounted> => {
  current = ALPHA;
  world.answers = { ...answers };
  world.calls = [];
  const Tab = page.Tab;
  const shown = await mount(<Redrawn>{() => <Tab />}</Redrawn>);
  await settleUntil(() => page.ready(shown.container), `${page.name} to draw`, runAsync);
  return shown;
};
const again = async (): Promise<void> => {
  await interact(async () => redraw());
};
/**
 * Redraws the tab every 50 ms of a FAKE clock (the shell on a busy link) until `done`, and fails naming `what` after
 * four simulated seconds. The answers it waits for are armed on the same clock: `slowly`.
 */
const redrawingUntil = async (done: () => boolean, what: string): Promise<void> => {
  const clock = installManualClock();
  try {
    for (let step = 0; step < 80; step += 1) {
      if (done()) return;
      await again();
      await runAsync(async () => {
        clock.advance(50);
        for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
      });
    }
    if (!done()) throw new Error(`redrawing every 50 ms, ${what} never became true`);
  } finally {
    clock.restore();
  }
};
/** An answer that comes 200 ms (of the fake clock) after it was asked for. */
const slowly =
  (answer: Answer): Answer =>
  async () => {
    await new Promise(resolve => setTimeout(resolve, 200));
    return await answer();
  };
const turns = async (count = 40): Promise<void> => {
  for (let index = 0; index < count; index += 1) await runAsync(async () => await new Promise(r => setTimeout(r, 0)));
};

for (const page of [DEVICES, GRANTS, SECURITY, AUDIT]) {
  describe(`${page.name}: a redraw reads again, behind the page`, () => {
    it('keeps the page, and what was typed or opened, while the machine is asked again', async () => {
      const shown = await open(page);
      await page.touch(shown.container);
      const before = page.shown(shown.container);
      const wait = holdAll(page.first);
      world.answers = wait.answers;
      await again();
      await turns();
      expect(page.ready(shown.container), 'the page is still drawn while the read is out').toBe(true);
      expect(page.kept(shown.container), 'what was typed or opened is still there').toBe(true);
      expect(page.shown(shown.container)).toBe(before);
      wait.release();
      await shown.unmount();
    });

    it('shows what changed elsewhere after the redraw (the accidental read is the freshness)', async () => {
      const shown = await open(page);
      const before = page.shown(shown.container);
      world.answers = { ...page.changed };
      await again();
      await settleUntil(() => page.shown(shown.container) !== before, `${page.name} to show the change`, runAsync);
      expect(page.shown(shown.container)).not.toBe(before);
      await shown.unmount();
    });

    it('keeps what was typed or opened when the new answer comes', async () => {
      const shown = await open(page);
      await page.touch(shown.container);
      const before = page.shown(shown.container);
      world.answers = { ...page.changed };
      await again();
      await settleUntil(() => page.shown(shown.container) !== before, `${page.name} to show the change`, runAsync);
      expect(page.kept(shown.container)).toBe(true);
      await shown.unmount();
    });

    it('a refusal shows at once and what was shown leaves the screen', async () => {
      const shown = await open(page);
      const some = Object.keys(page.first);
      world.answers = Object.fromEntries(some.map(key => [key, failing(refused())]));
      await again();
      await settleUntil(() => !page.ready(shown.container), `${page.name} to show the refusal`, runAsync);
      expect(page.shown(shown.container)).toBe('');
      await shown.unmount();
    });

    it('a failure nobody can name shows at once too', async () => {
      const shown = await open(page);
      world.answers = Object.fromEntries(Object.keys(page.first).map(key => [key, failing(unnamed())]));
      await again();
      await settleUntil(() => !page.ready(shown.container), `${page.name} to show the failure`, runAsync);
      await shown.unmount();
    });

    it('a closed connection keeps the page, and the next redraw reads again', async () => {
      const shown = await open(page);
      await page.touch(shown.container);
      const before = page.shown(shown.container);
      world.answers = Object.fromEntries(Object.keys(page.first).map(key => [key, failing(closed())]));
      await again();
      await turns();
      expect(page.ready(shown.container), 'the page stays while the connection is down').toBe(true);
      expect(page.shown(shown.container)).toBe(before);
      expect(page.kept(shown.container)).toBe(true);
      world.answers = { ...page.changed };
      await again();
      await settleUntil(
        () => page.shown(shown.container) !== before,
        `${page.name} to read once the machine is back`,
        runAsync,
      );
      await shown.unmount();
    });

    it('the computer going away and coming back redraws the tab, and the page reads again', async () => {
      current = ALPHA;
      world.answers = { ...page.first };
      const Tab = page.Tab;
      const shown = await mount(<Place>{() => <Tab />}</Place>);
      await settleUntil(() => page.ready(shown.container), `${page.name} to draw`, runAsync);
      const before = page.shown(shown.container);
      world.answers = Object.fromEntries(Object.keys(page.first).map(key => [key, failing(closed())]));
      await interact(async () => setOnline(false));
      await turns();
      expect(page.ready(shown.container), 'the page stays while the computer is away').toBe(true);
      world.answers = { ...page.changed };
      await interact(async () => setOnline(true));
      await settleUntil(
        () => page.shown(shown.container) !== before,
        `${page.name} to read once the computer is back`,
        runAsync,
      );
      await shown.unmount();
    });

    it('redraws that come faster than answers do not starve the page: a change elsewhere shows while they go on', async () => {
      const shown = await open(page);
      const before = page.shown(shown.container);
      world.answers = Object.fromEntries(
        Object.entries(page.changed).map(([route, answer]) => [route, slowly(answer)]),
      );
      await redrawingUntil(() => page.shown(shown.container) !== before, `${page.name} showing the change`);
      await shown.unmount();
    });

    it('redraws that come faster than answers do not starve a refusal either', async () => {
      const shown = await open(page);
      world.answers = Object.fromEntries(Object.keys(page.first).map(route => [route, slowly(failing(refused()))]));
      await redrawingUntil(() => !page.ready(shown.container), `${page.name} showing the refusal`);
      await shown.unmount();
    });

    it('a device-refused close (status 0, like an outage) is an answer: it shows at once and the rights are gone', async () => {
      const shown = await open(page);
      world.answers = Object.fromEntries(Object.keys(page.first).map(key => [key, failing(deviceRefused())]));
      await again();
      await settleUntil(() => !page.ready(shown.container), `${page.name} to show the refusal`, runAsync);
      expect(page.shown(shown.container)).toBe('');
      await shown.unmount();
    });

    it('a machine that locks itself takes the page off the screen at once, and it comes back once unlocked', async () => {
      current = ALPHA;
      world.answers = { ...page.first };
      const Tab = page.Tab;
      const shown = await mount(<Place>{() => <Tab />}</Place>);
      await settleUntil(() => page.ready(shown.container), `${page.name} to draw`, runAsync);
      await interact(async () => setLocked(true));
      expect(page.ready(shown.container), 'nothing of the machine stays behind the unlock prompt').toBe(false);
      expect(page.shown(shown.container)).toBe('');
      // the machine is locked: a connection that closes now cannot bring the old page back either
      world.answers = Object.fromEntries(Object.keys(page.first).map(key => [key, failing(closed())]));
      await again();
      await turns();
      expect(page.ready(shown.container)).toBe(false);
      world.answers = { ...page.first };
      await interact(async () => setLocked(false));
      await settleUntil(() => page.ready(shown.container), `${page.name} to come back`, runAsync);
      await shown.unmount();
    });

    it('a read that waits for the unlock never settles: nothing of the old answer stays on screen, and the page is back once unlocked and answered', async () => {
      current = ALPHA;
      world.answers = { ...page.first };
      const Tab = page.Tab;
      const shown = await mount(<Place>{() => <Tab />}</Place>);
      await settleUntil(() => page.ready(shown.container), `${page.name} to draw`, runAsync);
      const waiting = holdAll(page.first);
      world.answers = waiting.answers;
      await interact(async () => setLocked(true));
      await again();
      await turns();
      expect(page.ready(shown.container)).toBe(false);
      expect(page.shown(shown.container)).toBe('');
      expect(shown.container.querySelector('[data-linked-hosts]'), 'no linked hosts behind the prompt').toBeNull();
      await interact(async () => setLocked(false));
      expect(page.ready(shown.container), 'never the old answer shown first').toBe(false);
      waiting.release();
      await settleUntil(() => page.ready(shown.container), `${page.name} to come back after the unlock`, runAsync);
      await shown.unmount();
    });

    it('a first read that failed has nothing to keep: the error stands, the next redraw reads again', async () => {
      current = ALPHA;
      world.answers = Object.fromEntries(Object.keys(page.first).map(key => [key, failing(closed())]));
      const Tab = page.Tab;
      const shown = await mount(<Redrawn>{() => <Tab />}</Redrawn>);
      await turns();
      expect(page.ready(shown.container)).toBe(false);
      world.answers = { ...page.first };
      await again();
      await settleUntil(() => page.ready(shown.container), `${page.name} to read once the machine is back`, runAsync);
      await shown.unmount();
    });

    it('another machine starts from nothing in the same render', async () => {
      const shown = await open(page);
      const wait = holdAll(page.first);
      world.answers = wait.answers;
      current = BETA;
      await again();
      expect(page.shown(shown.container), 'nothing of the first machine under the second').toBe('');
      wait.release();
      await shown.unmount();
    });

    it('an older read that comes late does not replace a newer answer', async () => {
      const shown = await open(page);
      const before = page.shown(shown.container);
      const slow = holdAll(page.first);
      world.answers = slow.answers;
      await again();
      world.answers = { ...page.changed };
      await again();
      await settleUntil(
        () => page.shown(shown.container) !== before,
        `${page.name} to show the newer answer`,
        runAsync,
      );
      const newer = page.shown(shown.container);
      // the slow read comes back last, with the old machine state (it answers with its own first set).
      slow.release();
      await turns();
      expect(page.shown(shown.container)).toBe(newer);
      await shown.unmount();
    });
  });
}

describe('a save is not overtaken by an older read', () => {
  it('Devices: a revoke answered while an older list read is out keeps the revoke', async () => {
    const shown = await open(DEVICES, {
      'GET /v1/pair/devices': now(devicesView(THIS, PHONE)),
      'GET /v1/hosts': now({ hosts: [] }),
    });
    expect(DEVICES.shown(shown.container)).toContain(PHONE.id);
    const slow = held();
    world.answers = { ...world.answers, 'GET /v1/pair/devices': slow.answer };
    await again();
    // The read already out stays stale; the fresh read that follows the save hears the truth.
    world.answers = {
      ...world.answers,
      'GET /v1/pair/devices': now(devicesView(THIS)),
      'DELETE /v1/pair/devices/:deviceId': now(devicesView(THIS)),
    };
    const revoke = shown.container.querySelector(`[data-pair-revoke-device="${PHONE.id}"]`) as HTMLElement;
    await interact(async () => revoke.click());
    const confirm = shown.container.querySelector(`[data-pair-revoke-device-confirm="${PHONE.id}"]`) as HTMLElement;
    await interact(async () => confirm.click());
    await settleUntil(() => !DEVICES.shown(shown.container).includes(PHONE.id), 'the revoke to show', runAsync);
    // the older read comes back last, still listing the revoked phone.
    slow.release(devicesView(THIS, PHONE));
    await turns();
    expect(DEVICES.shown(shown.container)).not.toContain(PHONE.id);
    await shown.unmount();
  });

  it('What devices may do: a change answered while an older read is out keeps the change', async () => {
    const open_ = grantsView(true);
    const stepped = { ...open_, steppedUp: true, hostLocal: true };
    const shown = await open(GRANTS, { 'GET /v1/grants': now(stepped) });
    expect(GRANTS.shown(shown.container)).toBe('true');
    const slow = holdAll({ 'GET /v1/grants': now(stepped) });
    world.answers = {
      ...slow.answers,
      'PATCH /v1/grants': now({ ...stepped, ...grantsView(false), steppedUp: true, hostLocal: true }),
    };
    await again();
    const after = { ...stepped, ...grantsView(false), steppedUp: true, hostLocal: true };
    world.answers = { 'GET /v1/grants': now(after), 'PATCH /v1/grants': now(after) };
    const toggle = shown.container.querySelector('[data-grant-axis="fleet.use"]') as HTMLElement;
    const control = (
      toggle.matches('[role="switch"]') ? toggle : toggle.querySelector('[role="switch"]')
    ) as HTMLElement;
    await interact(async () => control.click());
    await settleUntil(() => GRANTS.shown(shown.container) === 'false', 'the change to show', runAsync);
    slow.release();
    await turns();
    expect(GRANTS.shown(shown.container), 'the older read (still true) came back last').toBe('false');
    await shown.unmount();
  });

  it('Security settings: a switch answered while an older read is out keeps the answer', async () => {
    const shown = await open(SECURITY);
    const mark = () => attrs(shown.container, '[data-security-switch="stepUpOnActions"]', 'data-checked');
    expect(mark()).toBe('no');
    const slow = holdAll(SECURITY.first);
    const on = { ...SETTINGS, settings: { ...SETTINGS.settings, stepUpOnActions: true } };
    world.answers = { ...slow.answers, 'PATCH /v1/security': now({ view: on, devicesExpiring: 0 }) };
    await again();
    world.answers = {
      ...SECURITY.first,
      'GET /v1/security': now(on),
      'PATCH /v1/security': now({ view: on, devicesExpiring: 0 }),
    };
    const control = shown.container.querySelector(
      '[data-security-switch="stepUpOnActions"] [role="switch"]',
    ) as HTMLElement;
    await interact(async () => control.click());
    await settleUntil(() => mark() === 'yes', 'the switch to show its answer', runAsync);
    slow.release();
    await turns();
    expect(mark(), 'the older read (still off) came back last').toBe('yes');
    await shown.unmount();
  });
});

describe('Security limits: a typed number over a value that moved elsewhere', () => {
  const settingsWith = (over: Record<string, number>) => ({ ...SETTINGS, settings: { ...SETTINGS.settings, ...over } });
  const input = (container: HTMLElement, field: string) =>
    container.querySelector(`[data-security-input="${field}"]`) as HTMLInputElement;
  const typed = async (container: HTMLElement, field: string, value: string) => {
    await interact(async () => typeInto(input(container, field), value));
  };
  const sent = () => world.calls.filter(route => route.startsWith('PATCH'));

  it('is dropped, with the moved-setting sentence, when a quiet answer brings another value; another typed number stays; nothing is sent', async () => {
    const shown = await open(SECURITY);
    await typed(shown.container, 'idleExpiryDays', '4');
    await typed(shown.container, 'deviceKeyRotationDays', '10');
    world.answers = { ...SECURITY.first, 'GET /v1/security': now(settingsWith({ idleExpiryDays: 1 })) };
    await again();
    await settleUntil(
      () => (shown.container.textContent ?? '').includes(SETTING_MOVED_SENTENCE),
      'the moved-setting sentence',
      runAsync,
    );
    expect(input(shown.container, 'idleExpiryDays').value, 'the typed 4 is gone, the machine now says 1').toBe('1');
    expect(input(shown.container, 'deviceKeyRotationDays').value, 'the other typed number stays').toBe('10');
    expect(sent()).toEqual([]);
    await shown.unmount();
  });

  it('the moved-setting sentence stays on the bar with nothing unsaved, and Dismiss takes it away', async () => {
    const shown = await open(SECURITY);
    await typed(shown.container, 'idleExpiryDays', '4');
    world.answers = { ...SECURITY.first, 'GET /v1/security': now(settingsWith({ idleExpiryDays: 1 })) };
    await again();
    await settleUntil(
      () => (shown.container.textContent ?? '').includes(SETTING_MOVED_SENTENCE),
      'the moved-setting sentence',
      runAsync,
    );
    const clear = [...shown.container.querySelectorAll<HTMLButtonElement>('button')].find(
      each => each.textContent === 'Dismiss',
    );
    expect(clear?.disabled, 'Dismiss is on').toBe(false);
    await interact(async () => clear?.click());
    expect(shown.container.textContent ?? '').not.toContain(SETTING_MOVED_SENTENCE);
    await shown.unmount();
  });

  it('stays when the re-read brings the same value, and says nothing', async () => {
    const shown = await open(SECURITY);
    await typed(shown.container, 'idleExpiryDays', '4');
    world.answers = { ...SECURITY.first, 'GET /v1/security': now(settingsWith({})) };
    await again();
    await turns();
    expect(input(shown.container, 'idleExpiryDays').value).toBe('4');
    expect(shown.container.textContent ?? '').not.toContain(SETTING_MOVED_SENTENCE);
    await shown.unmount();
  });

  it('is not tripped by the page’s own save', async () => {
    const shown = await open(SECURITY);
    await typed(shown.container, 'idleExpiryDays', '4');
    const saved = settingsWith({ idleExpiryDays: 4 });
    world.answers = {
      ...SECURITY.first,
      'PATCH /v1/security': now({ view: saved, devicesExpiring: 0 }),
      'GET /v1/security': now(saved),
    };
    const save = shown.container.querySelector('[data-security-save="form"]') as HTMLElement;
    await interact(async () => save.click());
    await settleUntil(() => sent().length === 1, 'the save to be sent', runAsync);
    await again();
    await turns();
    expect(input(shown.container, 'idleExpiryDays').value).toBe('4');
    expect(shown.container.textContent ?? '').not.toContain(SETTING_MOVED_SENTENCE);
    await shown.unmount();
  });

  it('a switch’s own answer that already carries another moved limit drops that typed number with the sentence; a second typed number stays', async () => {
    const shown = await open(SECURITY);
    await typed(shown.container, 'idleExpiryDays', '4');
    await typed(shown.container, 'deviceKeyRotationDays', '10');
    const after = settingsWith({ idleExpiryDays: 1, stepUpOnActions: true } as unknown as Record<string, number>);
    world.answers = {
      ...SECURITY.first,
      'PATCH /v1/security': now({ view: after, devicesExpiring: 0 }),
      'GET /v1/security': now(after),
    };
    await interact(async () => switchOf(shown.container, '[data-security-switch="stepUpOnActions"]').click());
    await settleUntil(
      () => (shown.container.textContent ?? '').includes(SETTING_MOVED_SENTENCE),
      'the moved-setting sentence',
      runAsync,
    );
    expect(input(shown.container, 'idleExpiryDays').value, 'the typed 4 is gone, the machine says 1').toBe('1');
    expect(input(shown.container, 'deviceKeyRotationDays').value, 'the second typed number stays').toBe('10');
    expect(sent().length, 'only the switch was sent, never the 4').toBe(1);
    await shown.unmount();
  });

  it('a switch refused because the setting moved: the re-read drops a typed number over another moved limit, with the sentence', async () => {
    const shown = await open(SECURITY);
    await typed(shown.container, 'idleExpiryDays', '4');
    await typed(shown.container, 'deviceKeyRotationDays', '10');
    world.answers = {
      ...SECURITY.first,
      'PATCH /v1/security': failing(new DaemonCallError(409, SETTING_MOVED_CODE, SETTING_MOVED_SENTENCE)),
      'GET /v1/security': now(settingsWith({ idleExpiryDays: 1 })),
    };
    await interact(async () => switchOf(shown.container, '[data-security-switch="stepUpOnActions"]').click());
    await settleUntil(
      () => input(shown.container, 'idleExpiryDays').value === '1',
      'the moved limit to show',
      runAsync,
    );
    expect(shown.container.textContent ?? '').toContain(SETTING_MOVED_SENTENCE);
    expect(input(shown.container, 'deviceKeyRotationDays').value).toBe('10');
    await shown.unmount();
  });

  const REFUSED_SWITCHES: ReadonlyArray<readonly [string, Record<string, number | boolean>]> = [
    ['the same switch was moved elsewhere', { stepUpOnActions: true }],
    ['another limit was moved elsewhere', { idleExpiryDays: 1 }],
    ['nothing else differs (control)', {}],
  ];
  for (const [how, over] of REFUSED_SWITCHES) {
    it(`a switch refused because the setting moved keeps its “Not saved” line after its own re-read, with no typed number: ${how}`, async () => {
      const shown = await open(SECURITY);
      world.answers = {
        ...SECURITY.first,
        'PATCH /v1/security': failing(new DaemonCallError(409, SETTING_MOVED_CODE, SETTING_MOVED_SENTENCE)),
        'GET /v1/security': now(settingsWith(over as unknown as Record<string, number>)),
      };
      await interact(async () => switchOf(shown.container, '[data-security-switch="stepUpOnActions"]').click());
      await settleUntil(
        () => world.calls.filter(route => route === 'GET /v1/security').length >= 2,
        'the re-read',
        runAsync,
      );
      await turns();
      expect(shown.container.textContent ?? '', 'the line on the switch’s row stays').toContain(SETTING_MOVED_SENTENCE);
      await shown.unmount();
    });
  }

  it('a save refused with nothing moved, then a later read brings another value: the typed number is dropped, with the sentence', async () => {
    const shown = await open(SECURITY);
    await typed(shown.container, 'idleExpiryDays', '4');
    world.answers = { ...SECURITY.first, 'PATCH /v1/security': failing(refused()) };
    const save = shown.container.querySelector('[data-security-save="form"]') as HTMLElement;
    await interact(async () => save.click());
    await settleUntil(() => sent().length === 1, 'the save to be sent', runAsync);
    await turns();
    expect(input(shown.container, 'idleExpiryDays').value).toBe('4');
    world.answers = { ...SECURITY.first, 'GET /v1/security': now(settingsWith({ idleExpiryDays: 1 })) };
    await again();
    await settleUntil(
      () => (shown.container.textContent ?? '').includes(SETTING_MOVED_SENTENCE),
      'the moved-setting sentence',
      runAsync,
    );
    expect(input(shown.container, 'idleExpiryDays').value).toBe('1');
    await shown.unmount();
  });

  const FAILED_SAVES: ReadonlyArray<readonly [string, () => Error]> = [
    ['refused (403)', refused],
    ['failed (503)', () => new DaemonCallError(503, 'unavailable', 'The machine could not be reached.')],
    ['connection closed', closed],
  ];
  for (const [how, failure] of FAILED_SAVES) {
    it(`a save ${how}, after a read brought a value moved elsewhere: the typed number over it is dropped, with the sentence`, async () => {
      const shown = await open(SECURITY);
      await typed(shown.container, 'idleExpiryDays', '4');
      const patch = holdAll({ 'PATCH /v1/security': failing(failure()) });
      world.answers = {
        ...SECURITY.first,
        ...patch.answers,
        'GET /v1/security': now(settingsWith({ idleExpiryDays: 1 })),
      };
      const save = shown.container.querySelector('[data-security-save="form"]') as HTMLElement;
      await interact(async () => save.click());
      await settleUntil(() => sent().length === 1, 'the save to be sent', runAsync);
      await again();
      await turns();
      patch.release();
      await settleUntil(
        () => (shown.container.textContent ?? '').includes(SETTING_MOVED_SENTENCE),
        'the moved-setting sentence',
        runAsync,
      );
      expect(input(shown.container, 'idleExpiryDays').value, 'the typed 4 is gone, the machine says 1').toBe('1');
      await shown.unmount();
    });
  }

  it('a failed save where the machine now holds exactly the number that was sent does not say "Not saved" (the answer may have been lost)', async () => {
    const shown = await open(SECURITY);
    await typed(shown.container, 'idleExpiryDays', '4');
    const patch = holdAll({ 'PATCH /v1/security': failing(closed()) });
    world.answers = {
      ...SECURITY.first,
      ...patch.answers,
      'GET /v1/security': now(settingsWith({ idleExpiryDays: 4 })),
    };
    const save = shown.container.querySelector('[data-security-save="form"]') as HTMLElement;
    await interact(async () => save.click());
    await settleUntil(() => sent().length === 1, 'the save to be sent', runAsync);
    await again();
    await turns();
    patch.release();
    await turns();
    expect(shown.container.textContent ?? '').not.toContain(SETTING_MOVED_SENTENCE);
    await shown.unmount();
  });

  it('a save refused with nothing moved keeps the typed number', async () => {
    const shown = await open(SECURITY);
    await typed(shown.container, 'idleExpiryDays', '4');
    world.answers = { ...SECURITY.first, 'PATCH /v1/security': failing(refused()) };
    const save = shown.container.querySelector('[data-security-save="form"]') as HTMLElement;
    await interact(async () => save.click());
    await settleUntil(() => sent().length === 1, 'the save to be sent', runAsync);
    await turns();
    expect(input(shown.container, 'idleExpiryDays').value).toBe('4');
    expect(shown.container.textContent ?? '').not.toContain(SETTING_MOVED_SENTENCE);
    await shown.unmount();
  });

  it('a read that answers first with the value the save is putting there does not trip the sentence while the save is out', async () => {
    const shown = await open(SECURITY);
    await typed(shown.container, 'idleExpiryDays', '4');
    const saved = settingsWith({ idleExpiryDays: 4 });
    const patch = holdAll({ 'PATCH /v1/security': now({ view: saved, devicesExpiring: 0 }) });
    world.answers = { ...SECURITY.first, ...patch.answers, 'GET /v1/security': now(saved) };
    const save = shown.container.querySelector('[data-security-save="form"]') as HTMLElement;
    await interact(async () => save.click());
    await settleUntil(() => sent().length === 1, 'the save to be sent', runAsync);
    await again();
    await turns();
    expect(shown.container.textContent ?? '', 'the read said 4 while the save was out').not.toContain(
      SETTING_MOVED_SENTENCE,
    );
    patch.release();
    await turns();
    expect(shown.container.textContent ?? '', 'nor when the save answers').not.toContain(SETTING_MOVED_SENTENCE);
    expect(input(shown.container, 'idleExpiryDays').value).toBe('4');
    await shown.unmount();
  });
});

interface SaveCase {
  readonly name: string;
  readonly page: Page;
  readonly first: Record<string, Answer>;
  readonly route: string;
  readonly saved: unknown;
  readonly elsewhere: Record<string, Answer>;
  readonly press: (container: HTMLElement) => Promise<void>;
  readonly isSaved: (container: HTMLElement) => boolean;
  readonly isElsewhere: (container: HTMLElement) => boolean;
}
const TABLET = device('e', 'Tablet');
const click = async (container: HTMLElement, selector: string) => {
  const node = container.querySelector(selector) as HTMLElement;
  await interact(async () => node.click());
};
const grantsAt = (fleet: boolean, terminal: boolean) => ({
  ...grantsView(fleet),
  steppedUp: true,
  hostLocal: true,
  capabilities: grantsView(fleet).capabilities.map(entry =>
    entry.capability === 'terminal' ? { ...entry, use: terminal, granted: { ...entry.granted, use: terminal } } : entry,
  ),
});
const rights = (container: HTMLElement) =>
  ['fleet.use', 'terminal.use'].map(axis => attrs(container, `[data-grant-axis="${axis}"]`, 'data-checked')).join(',');
function switchOf(container: HTMLElement, selector: string): HTMLElement {
  const node = container.querySelector(selector) as HTMLElement;
  return (node.matches('[role="switch"]') ? node : node.querySelector('[role="switch"]')) as HTMLElement;
}
const ON = { ...SETTINGS, settings: { ...SETTINGS.settings, stepUpOnActions: true } };
const stepUp = (container: HTMLElement) => attrs(container, '[data-security-switch="stepUpOnActions"]', 'data-checked');

const SAVE_CASES: readonly SaveCase[] = [
  {
    name: 'Devices',
    page: DEVICES,
    first: { 'GET /v1/pair/devices': now(devicesView(THIS, PHONE)), 'GET /v1/hosts': now({ hosts: [] }) },
    route: 'DELETE /v1/pair/devices/:deviceId',
    saved: devicesView(THIS),
    elsewhere: { 'GET /v1/pair/devices': now(devicesView(THIS, TABLET)), 'GET /v1/hosts': now({ hosts: [] }) },
    press: async container => {
      await click(container, `[data-pair-revoke-device="${PHONE.id}"]`);
      await click(container, `[data-pair-revoke-device-confirm="${PHONE.id}"]`);
    },
    isSaved: container => !DEVICES.shown(container).includes(PHONE.id) && !DEVICES.shown(container).includes(TABLET.id),
    isElsewhere: container => DEVICES.shown(container).includes(TABLET.id),
  },
  {
    name: 'What devices may do',
    page: GRANTS,
    first: { 'GET /v1/grants': now(grantsAt(true, true)) },
    route: 'PATCH /v1/grants',
    saved: grantsAt(false, true),
    elsewhere: { 'GET /v1/grants': now(grantsAt(false, false)) },
    press: async container => {
      const control = switchOf(container, '[data-grant-axis="fleet.use"]');
      await interact(async () => control.click());
    },
    isSaved: container => rights(container) === 'no,yes',
    isElsewhere: container => rights(container) === 'no,no',
  },
  {
    name: 'Security',
    page: SECURITY,
    first: SECURITY.first,
    route: 'PATCH /v1/security',
    saved: { view: ON, devicesExpiring: 0 },
    elsewhere: { 'GET /v1/passkeys': now(passkeysView('QUJD')), 'GET /v1/security': now(SETTINGS) },
    press: async container => {
      const control = switchOf(container, '[data-security-switch="stepUpOnActions"]');
      await interact(async () => control.click());
    },
    isSaved: container => stepUp(container) === 'yes',
    isElsewhere: container => stepUp(container) === 'no',
  },
];

for (const spec of SAVE_CASES) {
  describe(`${spec.name}: a save beside a read`, () => {
    const refusals = () => Object.fromEntries(Object.keys(spec.first).map(key => [key, failing(refused())]));

    it('a: a read begun after the save started, answering after it, shows what happened elsewhere', async () => {
      const shown = await open(spec.page, spec.first);
      const save = holdAll({ [spec.route]: now(spec.saved) });
      world.answers = { ...spec.first, ...save.answers };
      await spec.press(shown.container);
      const reads = holdAll(spec.elsewhere);
      world.answers = { ...reads.answers, ...save.answers };
      await again();
      save.release();
      await settleUntil(() => spec.isSaved(shown.container), `the ${spec.name} save to show`, runAsync);
      reads.release();
      await settleUntil(() => spec.isElsewhere(shown.container), 'what happened elsewhere to show', runAsync);
      await shown.unmount();
    });

    it('b: the same read, refused, shows the refusal and the rights leave', async () => {
      const shown = await open(spec.page, spec.first);
      const save = holdAll({ [spec.route]: now(spec.saved) });
      world.answers = { ...spec.first, ...save.answers };
      await spec.press(shown.container);
      const reads = holdAll(refusals());
      world.answers = { ...reads.answers, ...save.answers };
      await again();
      save.release();
      await settleUntil(() => spec.isSaved(shown.container), `the ${spec.name} save to show`, runAsync);
      reads.release();
      await settleUntil(() => !spec.page.ready(shown.container), 'the refusal to show', runAsync);
      await shown.unmount();
    });

    it('c: a refusal that was shown stays when the older save answer comes', async () => {
      const shown = await open(spec.page, spec.first);
      const save = holdAll({ [spec.route]: now(spec.saved) });
      world.answers = { ...spec.first, ...save.answers };
      await spec.press(shown.container);
      world.answers = { ...refusals(), ...save.answers };
      await again();
      await settleUntil(() => !spec.page.ready(shown.container), 'the refusal to show', runAsync);
      save.release();
      await turns();
      expect(spec.page.ready(shown.container), 'the rights are not back').toBe(false);
      await shown.unmount();
    });
  });
}

describe('Devices: linked hosts read behind their rows', () => {
  const HOST = { id: 'host-1', name: 'build box', pairedAt: '2026-12-19T08:00:00.000Z', local: false };
  it('an open Revoke? question and the row stay while the list is read again', async () => {
    const first = { ...DEVICES.first, 'GET /v1/hosts': now({ hosts: [HOST] }) };
    const shown = await open(DEVICES, first);
    await settleUntil(
      () => shown.container.querySelector('[data-linked-host="host-1"]') !== null,
      'the host row',
      runAsync,
    );
    await click(shown.container, '[data-linked-host-revoke="host-1"]');
    expect(shown.container.querySelector('[data-linked-host-confirming="host-1"]')).not.toBeNull();
    const wait = holdAll(first);
    world.answers = wait.answers;
    await again();
    await turns();
    expect(shown.container.querySelector('[data-linked-host="host-1"]'), 'the row is not emptied').not.toBeNull();
    expect(
      shown.container.querySelector('[data-linked-host-confirming="host-1"]'),
      'the question stays open',
    ).not.toBeNull();
    wait.release();
    await shown.unmount();
  });
});

describe('Security: what the last save said about a value that has since changed', () => {
  it('goes when a read brings another value', async () => {
    const shown = await open(SECURITY);
    world.answers = {
      ...SECURITY.first,
      'PATCH /v1/security': now({ view: ON, devicesExpiring: 0 }),
      'GET /v1/security': now(ON),
    };
    await interact(async () => switchOf(shown.container, '[data-security-switch="stepUpOnActions"]').click());
    await settleUntil(() => (shown.container.textContent ?? '').includes('now on'), 'the save sentence', runAsync);
    world.answers = { ...SECURITY.first, 'GET /v1/security': now(SETTINGS) };
    await again();
    await settleUntil(() => !(shown.container.textContent ?? '').includes('now on'), 'the sentence to go', runAsync);
    expect(stepUp(shown.container)).toBe('no');
    await shown.unmount();
  });
});

describe('Audit log: an older page is announced only when it is drawn', () => {
  const looked: string[][] = [];
  const listener = (event: Event) => looked.push([...(event as CustomEvent<{ deviceIds: string[] }>).detail.deviceIds]);
  const record = (event: string, over: object = {}) => ({ ...entry(event), ...over });
  const page = (kept: object[], total: number) => ({ records: kept, kept, keptTotal: total, unreadable: 0 });
  const SEEN = `fy_device_id_${'z'.repeat(22)}`;

  it('a page that comes back after the first page changed is not drawn and not announced', async () => {
    looked.length = 0;
    window.addEventListener('ferretry:devices-looked', listener);
    const queue: Answer[] = [now(page([record('grants.changed')], 3))];
    const shown = await open(AUDIT, { 'GET /v1/audit': async () => await (queue.shift() ?? now(page([], 0)))() });
    const olderRead = holdAll({ 'GET /v1/audit': now(page([record('device.paired', { subject: SEEN })], 3)) });
    queue.push(olderRead.answers['GET /v1/audit'] as Answer);
    await click(shown.container, '[data-security-log-older]');
    queue.push(now(page([record('terminal.opened')], 3)));
    await again();
    await settleUntil(
      () => attrs(shown.container, '[data-security-log-event]', 'data-security-log-event').includes('terminal.opened'),
      'the changed first page',
      runAsync,
    );
    olderRead.release();
    await turns();
    window.removeEventListener('ferretry:devices-looked', listener);
    expect(looked.flat(), 'a device nobody saw is not marked as looked at').not.toContain(SEEN);
    await shown.unmount();
  });
});
