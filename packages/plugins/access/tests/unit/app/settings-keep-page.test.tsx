import '../../support/app/dom.ts';
import { describe, expect, it } from 'bun:test';
import { DaemonCallError, useViewPlace } from '@ferretry/app';
import { WithViewPlace } from '@ferretry/app/testing';
import {
  CAPABILITY_NAMES,
  type CapabilityGrants,
  type CapabilityName,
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
function Place({ children }: { readonly children: () => ReactNode }) {
  const [online, set] = useState(true);
  setOnline = set;
  const place = { daemon: 'daemon-alpha', machine: 'daemon-alpha', online, authority: () => ({ kind: 'open' }) };
  return <WithViewPlace place={place as never}>{children()}</WithViewPlace>;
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
    'GET /v1/pair/linked-hosts': now({ hosts: [] }),
  },
  changed: {
    'GET /v1/pair/devices': now(devicesView(THIS, PHONE)),
    'GET /v1/pair/linked-hosts': now({ hosts: [] }),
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
      'GET /v1/pair/linked-hosts': now({ hosts: [] }),
    });
    expect(DEVICES.shown(shown.container)).toContain(PHONE.id);
    const slow = held();
    world.answers = { ...world.answers, 'GET /v1/pair/devices': slow.answer };
    await again();
    world.answers = {
      ...world.answers,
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
});
