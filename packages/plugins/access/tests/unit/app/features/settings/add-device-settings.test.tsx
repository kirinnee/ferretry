import { describe, expect, it } from 'bun:test';
import { type ReactNode, useContext } from 'react';
import { ShellContext, WithSlotPanels } from '@ferretry/app/testing';
import { InstantSchema } from '@ferretry/std';
import {
  CAPABILITY_NAMES,
  type CapabilityGrant,
  type CapabilityGrants,
  type CapabilityName,
} from '@ferretry/core-gate/contract';
import type {
  DeviceGrantsPatch,
  DeviceUnlockPatch,
  PairedDevice,
  PairedDevicesView,
  PairingCodeMintResponse,
  PairingId,
  PairingInvitationLink,
} from '../../../../../contract/index.ts';

import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';

/** The real switch button inside the span that carries a `data-device-grant` mark. */
const switchIn = (mark: ReactTestInstance | undefined) =>
  mark?.find(node => typeof node.type === 'string' && node.props.role === 'switch');
import should from 'should';
import {
  AddDeviceCard,
  AddDeviceSurface,
  type PairingClientFactory,
} from '../../../../../app/features/settings/add-device-settings.tsx';
import { DEVICE_NOTE_SLOT } from '../../../../../app/features/settings/device-note-slot.ts';
import { daemonConnection } from '../../../../../app/shell-pairing.ts';
import '../../../../support/app/dom.ts';
import { render, run, runAsync } from '../../../../support/app/react.ts';

const DAEMON_ID = `fy_daemon_${'a'.repeat(43)}`;
const PAIRING_ID = `fy_pair_${'b'.repeat(22)}` as PairingId;
const DEVICE_ID = `fy_device_id_${'c'.repeat(22)}`;
const OTHER_DEVICE_ID = `fy_device_id_${'d'.repeat(22)}`;
const NOW = Date.parse('2026-08-03T12:01:00.000Z');

const connection = (id = DAEMON_ID) =>
  daemonConnection({ daemonId: id, baseUrl: 'https://workstation.example.test', deviceId: `token-${id}` });

const code = {
  pairingId: PAIRING_ID,
  code: '7F3K-Q2ND',
  ttlSeconds: 120,
  expiresAt: InstantSchema.parse('2026-08-03T12:02:00.000Z'),
  daemonId: DAEMON_ID,
  daemonName: 'workstation',
  grants: 'full',
} as const;

/** A mint whose address any device can dial, which is the only one that gets a QR. */
const minted = (overrides: Partial<PairingInvitationLink> = {}): PairingCodeMintResponse => ({
  ...code,
  daemonUrl: 'https://workstation.example.test',
  pairUrl: `https://ferretry.pages.dev/pair#v1;url=https%3A%2F%2Fworkstation.example.test;code=7F3K-Q2ND;fp=${DAEMON_ID}`,
  reach: 'any-device',
  ...overrides,
});

/**
 * The two mints that are NOT error cases and must still render.
 *
 * A loopback-bound daemon is the default install and a wildcard-bound one is serving normally. A panel
 * tested only against the dialable case is how a QR of `127.0.0.1` reached a phone.
 */
const mintedLocalOnly = (): PairingCodeMintResponse =>
  minted({
    daemonUrl: 'http://127.0.0.1:7431',
    pairUrl: `https://ferretry.pages.dev/pair#v1;url=http%3A%2F%2F127.0.0.1%3A7431;code=7F3K-Q2ND;fp=${DAEMON_ID}`,
    reach: 'local-only',
  });
const mintedWithoutLink = (): PairingCodeMintResponse => ({ ...code, refusal: 'wildcard-bind' });
/**
 * THE DEFAULT INSTALL ONCE A RENDEZVOUS CAN BE DISCOVERED, which is the combination this file had no
 * case for. The direct address is still loopback — so the notice is owed — and another device can
 * still redeem the link, because the scanning phone finds the same hosted rendezvous the daemon did.
 * The panel renders those on two independent conditions, so only a case that is BOTH can catch them
 * being collapsed back together.
 */
const mintedRelayedLocalOnly = (): PairingCodeMintResponse =>
  minted({
    daemonUrl: 'http://127.0.0.1:7431',
    pairUrl: `https://ferretry.pages.dev/pair#v1;url=http%3A%2F%2F127.0.0.1%3A7431;code=7F3K-Q2ND;fp=${DAEMON_ID}`,
    reach: 'local-only',
    discoveredRelayUrl: 'wss://relay.example',
  });

const grantsOf = (held: Partial<Record<CapabilityName, Partial<CapabilityGrant>>> = { fleet: { use: true } }) =>
  Object.fromEntries(
    CAPABILITY_NAMES.map(capability => [capability, { use: false, configure: false, ...held[capability] }]),
  ) as CapabilityGrants;

/** What the caller below may turn ON: fleet both ways and a terminal's use, nothing else. */
const MAY_WIDEN = grantsOf({ fleet: { use: true, configure: true }, terminal: { use: true } });

const device = (overrides: Partial<PairedDevice> = {}): PairedDevice => ({
  id: DEVICE_ID,
  name: 'Pixel 8',
  platform: 'browser',
  createdAt: InstantSchema.parse('2026-08-01T09:00:00.000Z'),
  lastSeenAt: InstantSchema.parse('2026-08-03T11:00:00.000Z'),
  idleExpiresAt: InstantSchema.parse('2026-12-31T00:00:00.000Z'),
  grants: grantsOf(),
  ...overrides,
});

const view = (overrides: Partial<PairedDevicesView> = {}): PairedDevicesView => ({
  devices: [device()],
  hostLocal: true,
  thisDeviceId: DEVICE_ID,
  mayWiden: MAY_WIDEN,
  ...overrides,
});

const text = (renderer: ReactTestRenderer): string => JSON.stringify(renderer.toJSON());

/** The pairing address as a person reads and copies it: the pieces it is cut into (for a line break) joined back. */
const pairUrlText = (renderer: ReactTestRenderer): string => {
  const read = (node: ReactTestInstance | string): string =>
    typeof node === 'string' ? node : node.children.map(read).join('');
  return read(renderer.root.findByProps({ 'data-pair-url': '' }));
};

const marked = (renderer: ReactTestRenderer, attribute: string, value?: string) =>
  renderer.root.findAll(
    node =>
      typeof node.type === 'string' &&
      node.props[attribute] !== undefined &&
      (value === undefined || node.props[attribute] === value),
  );

const card = (overrides: Partial<Parameters<typeof AddDeviceCard>[0]> = {}) =>
  render(
    <AddDeviceCard
      connection={connection()}
      view={view()}
      invite={null}
      nowMs={NOW}
      form="laptop"
      onChooseForm={() => {}}
      onMint={() => {}}
      onDiscardInvite={() => {}}
      onRevokeCode={() => {}}
      onRevokeDevice={() => {}}
      onChangeDeviceGrants={() => {}}
      onChangeDeviceUnlock={() => {}}
      {...overrides}
    />,
  );

describe('AddDeviceCard', () => {
  it('marks itself with the daemon it belongs to, so a code cannot be read as another machine’s', () => {
    // #233's invariant, at the surface: one browser can be paired to several machines, and everything on
    // this panel — the code, the list, every revoke — belongs to exactly one of them.
    // Arrange, Act
    const renderer = card();

    // Assert
    should(marked(renderer, 'data-add-device-surface', DAEMON_ID)).have.length(1);
  });

  it('offers the button when no code is live and hides it while one is on screen', () => {
    // Two live codes cannot exist — minting replaces its predecessor on the daemon — so offering the
    // button beside a working code would quietly kill the code somebody is currently showing a phone.
    // Arrange, Act
    const idle = card();
    const showing = card({ invite: minted() });

    // Assert
    should(marked(idle, 'data-pair-mint')).have.length(1);
    should(marked(showing, 'data-pair-mint')).be.empty();
  });

  it('P69 shows the QR, the code and the same link as selectable text for an address any device can dial', () => {
    // Cameras fail and people retype. All three carry the same credential, which is why they appear
    // together rather than as a fallback somebody has to go looking for.
    // Arrange, Act
    const renderer = card({ invite: minted() });

    // Assert
    should(marked(renderer, 'data-pair-qr')).have.length(1);
    should(marked(renderer, 'data-pair-code')).have.length(1);
    should(marked(renderer, 'data-pair-url')).have.length(1);
    expect(text(renderer)).toContain('7F3K-Q2ND');
    expect(pairUrlText(renderer)).toContain('ferretry.pages.dev/pair');
    // The QR is drawn in this tab: an SVG path, not a request to anybody.
    should(marked(renderer, 'data-qr-version')).have.length(1);
    // A phone IS the caller a QR is for, so both the heading and the disclosure may say so here.
    expect(text(renderer)).toContain('Show this to the device you are adding');
    expect(text(renderer)).toContain('Show it to the phone you are adding');
  });

  it('P100 draws a pairing URL in this tab, asking no network, image service or other party for it', () => {
    // The std encoder test proves the symbol decodes; THIS proves Access's own path (the card's symbol, drawn
    // through the shell's `localQr`) reaches no network to get it. Any request at all would land here.
    // Arrange
    const requests: string[] = [];
    const network = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      requests.push(String(input));
      throw new Error('the pairing QR must be drawn locally; no request may be made');
    }) as unknown as typeof globalThis.fetch;
    try {
      // Act
      const renderer = card({ invite: minted() });

      // Assert — a whole symbol, and nobody else ever saw the link.
      should(marked(renderer, 'data-pair-qr')).have.length(1);
      should(marked(renderer, 'data-qr-version')).have.length(1);
      should(requests).eql([]);
    } finally {
      globalThis.fetch = network;
    }
  });

  it('P70 draws no QR for an address only this machine can dial, and says who can redeem it', () => {
    // THE BLOCKER, IN THE BROWSER. The default daemon advertises loopback, and a QR of that address is
    // an offer to a phone that would dial ITSELF. The link stays — the browser reading this panel is
    // exactly the caller it works for — and what replaces the QR is the sentence saying so.
    // Arrange, Act
    const renderer = card({ invite: mintedLocalOnly() });

    // Assert
    should(marked(renderer, 'data-pair-qr')).be.empty();
    should(marked(renderer, 'data-pair-offer', 'local-only')).have.length(1);
    should(marked(renderer, 'data-pair-local-only')).have.length(1);
    should(marked(renderer, 'data-pair-url')).have.length(1);
    should(marked(renderer, 'data-pair-code')).have.length(1);
    expect(text(renderer)).toContain('Only a browser on this machine can redeem this link');
    // Never a dead end: the audience arrives with the supported way to pair a phone.
    expect(text(renderer)).toContain('a loopback listener');
    expect(text(renderer)).toContain('no separate public-address setting yet');
    // The heading and the disclosure must not send the reader looking for a phone that cannot use this.
    expect(text(renderer)).toContain('Open this on this machine');
    expect(text(renderer)).not.toContain('Show this to the device you are adding');
    expect(text(renderer)).toContain('Show it to a browser on this machine');
    expect(text(renderer)).not.toContain('Show it to the phone you are adding');
  });

  it('P70 draws BOTH the QR and the local-only notice when a discovered rendezvous makes loopback redeemable', () => {
    // THE COMBINATION THAT MOTIVATED THE SPLIT, AND HAD NO TEST. The QR and the notice used to move
    // together because they only ever had one cause: a local-only link could not be redeemed elsewhere,
    // so it earned a warning INSTEAD of a QR. A loopback bind on a discoverable rendezvous breaks that
    // in half — the link IS redeemable, and the address is still local, so the reader is owed both.
    // Suppressing the notice because a QR appeared would delete the disclosure exactly when there is
    // something new to disclose. `fy pair` has the equivalent case; without this one the two surfaces
    // could silently diverge where §14 says they must agree.
    // Arrange, Act
    const renderer = card({ invite: mintedRelayedLocalOnly() });

    // Assert — both, on one panel.
    should(marked(renderer, 'data-pair-qr')).have.length(1);
    should(marked(renderer, 'data-pair-local-only')).have.length(1);
    should(marked(renderer, 'data-pair-offer', 'local-only')).have.length(1);
    // The disclosure names the rendezvous and what it can and cannot observe.
    expect(text(renderer)).toContain('wss://relay.example');
    expect(text(renderer)).toContain('another device can redeem it through');
    expect(text(renderer)).toContain('can never read the code or the exchange');
    // A QR is genuinely on the glass, so nothing may claim otherwise — the contradiction the plain
    // local-only sentence would have printed if it had been reused here unchanged.
    expect(text(renderer)).not.toContain('no QR is drawn');
    expect(text(renderer)).toContain('Show this to the device you are adding');
    // THE QR CARRIES THE ORDINARY LINK. The rendezvous is disclosed beside it and is not in the
    // fragment; the phone finds that address for itself.
    expect(pairUrlText(renderer)).toContain('ferretry.pages.dev/pair#v1;');
    expect(text(renderer)).not.toContain('#v2;');
    expect(text(renderer)).not.toContain(';relay=');
  });

  it('offers no link at all when the daemon has no address, and still shows the code', () => {
    // A wildcard-bound daemon is serving normally with nothing to hand out. The code was minted and is
    // redeemable by a browser somebody points at the machine themselves, so it stays on screen; the
    // link and the QR do not exist to show.
    // Arrange, Act
    const renderer = card({ invite: mintedWithoutLink() });

    // Assert
    should(marked(renderer, 'data-pair-offer', 'refusal')).have.length(1);
    should(marked(renderer, 'data-pair-qr')).be.empty();
    should(marked(renderer, 'data-pair-url')).be.empty();
    should(marked(renderer, 'data-pair-code')).have.length(1);
    expect(text(renderer)).toContain('binds every interface');
    expect(text(renderer)).not.toContain('ferretry.pages.dev/pair#');
    // Nothing here can be shown to anybody, so neither the heading nor the disclosure should say so.
    expect(text(renderer)).toContain('No link to hand out');
    expect(text(renderer)).not.toContain('Show this to the device you are adding');
    expect(text(renderer)).toContain('keep it to yourself');
    expect(text(renderer)).not.toContain('Show it to the phone you are adding');
    expect(text(renderer)).not.toContain('Show it to a browser on this machine');
  });

  it('counts down while the code lives and says plainly when it has run out', () => {
    // Arrange
    const live = card({ invite: minted() });
    const dead = card({ invite: minted(), nowMs: Date.parse('2026-08-03T12:05:00.000Z') });

    // Act, Assert
    should(marked(live, 'data-pair-countdown', 'live')).have.length(1);
    expect(text(live)).toContain('1:00');
    should(marked(dead, 'data-pair-countdown', 'expired')).have.length(1);
    // An expired code stops being shown as a credential: no QR, no link, and the reason it is gone.
    should(marked(dead, 'data-pair-qr')).be.empty();
    should(marked(dead, 'data-pair-url')).be.empty();
    expect(text(dead)).toContain('can no longer add a device');
    // And the headline says the code is gone rather than pointing at a hand-off that no longer exists —
    // there is nothing left on this screen for anybody to be shown.
    expect(text(dead)).toContain('This code has run out');
    expect(text(dead)).not.toContain('Show this to the device you are adding');
  });

  it('says what the code gives away while it is on screen', () => {
    // Arrange, Act
    const rendered = text(card({ invite: minted() }));

    // Assert
    expect(rendered).toContain('Anyone who reads this code');
    expect(rendered).toContain('camera app');
  });

  it('separates ending the code on the machine from clearing it off this screen', () => {
    // A person who presses Done and walks away has NOT revoked anything, and being wrong about that is
    // how a live code is left on a machine somebody thinks they closed.
    // Arrange
    const revoked: string[] = [];
    const discarded: string[] = [];
    const renderer = card({
      invite: minted(),
      onRevokeCode: () => revoked.push('revoke'),
      onDiscardInvite: () => discarded.push('discard'),
    });

    // Act
    run(() => marked(renderer, 'data-pair-revoke-code')[0]?.props.onClick());
    run(() => marked(renderer, 'data-pair-revoke-code-confirm')[0]?.props.onClick());
    run(() => marked(renderer, 'data-pair-discard')[0]?.props.onClick());

    // Assert
    should([revoked, discarded]).deepEqual([['revoke'], ['discard']]);
    expect(text(renderer)).toContain('keeps working until it runs out');
  });

  it('P127 lists each device with what revoking it will do, and marks the caller’s own', () => {
    // Arrange
    const renderer = card({
      view: view({ devices: [device(), device({ id: OTHER_DEVICE_ID, name: 'iPad' })] }),
    });

    // Act, Assert
    should(marked(renderer, 'data-paired-device')).have.length(2);
    should(marked(renderer, 'data-paired-device-self')).have.length(1);
    expect(text(renderer)).toContain('signs this browser out of this machine');
    expect(text(renderer)).toContain('iPad’s access');
  });

  it('P125 shows, beside each row’s revoke, the note the rules owner gives for that device and no other', () => {
    // Arrange: the count of standing rules a revoke suspends is Accounts'; Access places it on the right row.
    const renderer = card({
      view: view({ devices: [device(), device({ id: OTHER_DEVICE_ID, name: 'iPad' })] }),
      deviceNote: deviceId => `rules note for ${deviceId}`,
    });

    // Act, Assert
    expect(text(renderer)).toContain(`rules note for ${OTHER_DEVICE_ID}`);
    should(text(renderer).split('rules note for ').length - 1).equal(2);
  });

  it('reports each revoke against the device the row is for', () => {
    // Arrange
    const asked: string[] = [];
    const renderer = card({
      view: view({ devices: [device(), device({ id: OTHER_DEVICE_ID, name: 'iPad' })] }),
      onRevokeDevice: id => asked.push(id),
    });

    // Act
    run(() => marked(renderer, 'data-pair-revoke-device', OTHER_DEVICE_ID)[0]?.props.onClick());
    run(() => marked(renderer, 'data-pair-revoke-device-confirm', OTHER_DEVICE_ID)[0]?.props.onClick());

    // Assert
    should(asked).deepEqual([OTHER_DEVICE_ID]);
  });

  it('never presents an empty list as evidence that nothing may reach the machine', () => {
    // Arrange, Act
    const rendered = text(card({ view: view({ devices: [], thisDeviceId: undefined }) }));

    // Assert
    expect(rendered).toContain('No devices are paired');
    expect(rendered).toContain('Adding a device is how that changes');
  });

  it('never says a browser is at the machine, whatever the daemon reports about the request', () => {
    // A browser is a paired device wherever it runs; only the CLI is at the machine. So no badge
    // claims either, and the view's `hostLocal` does not move any sentence.
    // Arrange, Act
    const here = text(card());
    const away = text(card({ view: view({ hostLocal: false }) }));

    // Assert
    for (const rendered of [here, away]) {
      expect(rendered).not.toContain('at this machine');
      expect(rendered).not.toContain('away from this machine');
    }
  });

  it('renders a daemon’s failure sentence whole', () => {
    // Arrange, Act
    const rendered = text(
      card({ failure: { message: 'the operator has not granted the UI the use of device pairing.' } }),
    );

    // Assert
    expect(rendered).toContain('has not granted the UI the use of device pairing');
  });

  it('explains rather than blanks when a link is too long to encode', () => {
    // Arrange — a pair URL far longer than this protocol produces, which no version-20 symbol can hold.
    const renderer = card({ invite: minted({ pairUrl: `https://ferretry.pages.dev/pair#${'x'.repeat(900)}` }) });

    // Act, Assert
    should(marked(renderer, 'data-pair-qr-failure')).have.length(1);
    should(marked(renderer, 'data-pair-url')).have.length(1);
  });

  it('offers the button beside a refused mint and renders the daemon’s sentence whole', () => {
    // The step-up is the carrier's business: a refusal that still reaches this panel is shown verbatim,
    // and the button stays so the person can try again.
    // Arrange, Act
    const refusal = 'the operator has not granted the UI the use of device pairing.';
    const renderer = card({ failure: { message: refusal, code: 'grant_not_granted' } });

    // Assert
    should(marked(renderer, 'data-pair-mint')).have.length(1);
    should(marked(renderer, 'data-pair-failure')).have.length(1);
    expect(text(renderer)).toContain(refusal);
  });

  it('says nothing about a password anywhere on the panel', () => {
    // Arrange, Act
    const idle = text(card());
    const showing = text(card({ invite: minted() }));

    // Assert
    expect(idle).not.toMatch(/password/i);
    expect(showing).not.toMatch(/password/i);
  });
});

describe('AddDeviceCard capabilities', () => {
  const IPAD = device({
    id: OTHER_DEVICE_ID,
    name: 'iPad',
    grants: grantsOf({ fleet: { use: true, configure: true } }),
  });
  const switchFor = (renderer: ReactTestRenderer, id: string, capability: string, axis: string) =>
    switchIn(marked(renderer, 'data-device-grant', `${id}:${capability}.${axis}`)[0]);

  it('puts ten capabilities by two axes behind a disclosure on every device, closed by default', () => {
    // Twenty switches per device would bury the list at 390px, so the rows stay a summary line.
    // Arrange, Act
    const renderer = card({ view: view({ devices: [device(), IPAD] }) });

    // Assert
    should(marked(renderer, 'data-device-capabilities')).have.length(2);
    should(marked(renderer, 'data-device-capabilities')[0]?.props.open).equal(false);
    should(marked(renderer, 'data-device-capability')).have.length(20);
    should(marked(renderer, 'data-device-grant')).have.length(40);
    for (const capability of CAPABILITY_NAMES)
      should(marked(renderer, 'data-device-capability', capability)).have.length(2);
    // The summary says how much this device holds without opening anything.
    expect(text(renderer)).toContain('1 of 10');
    expect(text(renderer)).toContain('Secrets');
  });

  it('opens the disclosure a screenshot or deep link asks for, and says none for a device with nothing', () => {
    // Arrange, Act
    const renderer = card({
      view: view({ devices: [device({ grants: grantsOf({}) }), IPAD] }),
      capabilitiesOpenFor: OTHER_DEVICE_ID,
    });

    // Assert
    should(marked(renderer, 'data-device-capabilities', OTHER_DEVICE_ID)[0]?.props.open).equal(true);
    should(marked(renderer, 'data-device-capabilities', DEVICE_ID)[0]?.props.open).equal(false);
    should(marked(renderer, 'data-device-capabilities-count')[0]?.children.join('')).equal('none');
    // The disclosure is the browser's own: toggling it is reflected, never persisted.
    run(() =>
      marked(renderer, 'data-device-capabilities', DEVICE_ID)[0]?.props.onToggle({ currentTarget: { open: true } }),
    );
    should(marked(renderer, 'data-device-capabilities', DEVICE_ID)[0]?.props.open).equal(true);
  });

  it('shows each switch as the device’s own grant, so a device holding fleet.use reads on and nothing else', () => {
    // Arrange, Act
    const renderer = card();

    // Assert
    should(switchFor(renderer, DEVICE_ID, 'fleet', 'use')?.props['aria-checked']).equal(true);
    should(switchFor(renderer, DEVICE_ID, 'fleet', 'configure')?.props['aria-checked']).equal(false);
    should(switchFor(renderer, DEVICE_ID, 'terminal', 'use')?.props['aria-checked']).equal(false);
    should(switchFor(renderer, DEVICE_ID, 'secrets', 'use')?.props['aria-checked']).equal(false);
  });

  it('disables a widen the caller may not make and puts the reason and the host command beside it', () => {
    // A switch that fails on press teaches somebody the product is broken; the machine decided, and the
    // sentence beside the switch says which command does it instead.
    // Arrange, Act
    const renderer = card({ clientName: 'ferret' });

    // Assert
    const refused = switchFor(renderer, DEVICE_ID, 'filesystem', 'use');
    should(refused?.props.disabled).equal(true);
    should(
      marked(renderer, 'data-device-grant', `${DEVICE_ID}:filesystem.use`)[0]?.props['data-device-grant-blocked'],
    ).equal('yes');
    const reason = marked(renderer, 'data-device-grant-reason', `${DEVICE_ID}:filesystem.use`);
    should(reason).have.length(1);
    expect(text(renderer)).toContain('ferret device grant <device> filesystem --use');
    // A widen it MAY make is a live switch with nothing beside it.
    should(switchFor(renderer, DEVICE_ID, 'terminal', 'use')?.props.disabled).equal(false);
    should(marked(renderer, 'data-device-grant-reason', `${DEVICE_ID}:terminal.use`)).be.empty();
  });

  it('threads the app’s binary name by default and never leaves the caller without a remedy', () => {
    // Arrange, Act
    const renderer = card();

    // Assert
    expect(text(renderer)).toContain('fy device grant <device> secrets --use');
  });

  it('keeps narrowing live even when nothing at all may be widened', () => {
    // Narrowing needs only a step-up, and the router raises that prompt; the browser never pre-empts it.
    // Arrange, Act
    const renderer = card({ view: view({ mayWiden: grantsOf({}), devices: [IPAD] }) });

    // Assert
    should(switchFor(renderer, OTHER_DEVICE_ID, 'fleet', 'use')?.props.disabled).equal(false);
    should(switchFor(renderer, OTHER_DEVICE_ID, 'fleet', 'configure')?.props.disabled).equal(false);
    should(switchFor(renderer, OTHER_DEVICE_ID, 'terminal', 'use')?.props.disabled).equal(true);
  });

  it('reports the partial patch a press means, including the configure-implies-use coupling', () => {
    // Arrange
    const asked: [string, DeviceGrantsPatch][] = [];
    const renderer = card({
      view: view({
        devices: [device(), IPAD],
        mayWiden: grantsOf({ fleet: { use: true, configure: true }, terminal: { use: true, configure: true } }),
      }),
      onChangeDeviceGrants: (id, patch) => asked.push([id, patch]),
    });

    // Act
    run(() => switchFor(renderer, DEVICE_ID, 'terminal', 'use')?.props.onClick());
    run(() => switchFor(renderer, DEVICE_ID, 'terminal', 'configure')?.props.onClick());
    run(() => switchFor(renderer, OTHER_DEVICE_ID, 'fleet', 'use')?.props.onClick());
    run(() => switchFor(renderer, OTHER_DEVICE_ID, 'fleet', 'configure')?.props.onClick());

    // Assert
    should(asked).deepEqual([
      [DEVICE_ID, { terminal: { use: true } }],
      [DEVICE_ID, { terminal: { use: true, configure: true } }],
      [OTHER_DEVICE_ID, { fleet: { use: false, configure: false } }],
      [OTHER_DEVICE_ID, { fleet: { configure: false } }],
    ]);
  });

  it('marks the caller’s own row and warns that narrowing oneself is undone only elsewhere', () => {
    // Arrange, Act
    const renderer = card({ view: view({ devices: [device(), IPAD] }) });

    // Assert — exactly one note, on the row that is this device, and none on the other.
    should(marked(renderer, 'data-device-grant-self-note')).have.length(1);
    should(marked(renderer, 'data-paired-device-self')).have.length(1);
    expect(text(renderer)).toContain('only be switched back on at the machine');
  });

  it('shows a refusal on the device it was for, whole, and not on its neighbours', () => {
    // Arrange, Act
    const sentence =
      'terminal.use can only be turned on at the machine: run `fy device grant <device> terminal --use`.';
    const renderer = card({
      view: view({ devices: [device(), IPAD] }),
      grantFailure: { deviceId: OTHER_DEVICE_ID, failure: { message: sentence, code: 'grant_forbidden' } },
    });

    // Assert
    should(marked(renderer, 'data-device-grant-failure')).have.length(1);
    should(marked(renderer, 'data-device-grant-failure', OTHER_DEVICE_ID)).have.length(1);
    expect(text(renderer)).toContain('can only be turned on at the machine');
  });

  it('names no password anywhere in the capabilities', () => {
    // Arrange, Act
    const rendered = text(card({ capabilitiesOpenFor: DEVICE_ID }));

    // Assert: the unlock is the row's own switch above the disclosure, never one of the capabilities.
    expect(rendered).not.toMatch(/password/i);
  });
});

/** The radio for one answer of "Phone or laptop?". */
const formRadio = (renderer: ReactTestRenderer, form: string) =>
  renderer.root.find(node => node.type === 'input' && node.props.type === 'radio' && node.props.value === form);

describe('AddDeviceCard, phone or laptop', () => {
  it('asks "Phone or laptop?" before a code is minted, with one plain sentence for the answer it holds', () => {
    // Arrange, Act
    const asPhone = card({ form: 'phone' });
    const asLaptop = card({ form: 'laptop' });

    // Assert
    should(marked(asPhone, 'data-pair-form', 'phone')).have.length(1);
    expect(text(asPhone)).toContain('Phone or laptop?');
    expect(text(asPhone)).toContain('A phone has no unlock screen: your phone’s own lock is the check.');
    expect(text(asLaptop)).toContain('A laptop unlocks with a passkey first');
    should(formRadio(asLaptop, 'laptop').props.checked).equal(true);
    should(formRadio(asLaptop, 'phone').props.checked).equal(false);
  });

  it('reports the answer a press means, and does not ask again while a code is on screen', () => {
    // Arrange
    const asked: string[] = [];
    const renderer = card({ onChooseForm: form => asked.push(form) });

    // Act
    run(() => formRadio(renderer, 'phone').props.onChange());

    // Assert
    should(asked).eql(['phone']);
    should(marked(card({ invite: minted() }), 'data-pair-form')).be.empty();
  });

  it('says back which form the machine applied, reading a mint that names none as a laptop', () => {
    // Arrange, Act
    const phone = card({ invite: { ...minted(), form: 'phone' } });
    const unnamed = card({ invite: minted() });

    // Assert
    should(marked(phone, 'data-invite-form')[0]?.props['data-invite-form']).equal('phone');
    expect(text(phone)).toContain('A phone has no unlock screen');
    should(marked(unnamed, 'data-invite-form')[0]?.props['data-invite-form']).equal('laptop');
  });
});

describe('AddDeviceCard, the unlock switch on each device', () => {
  const IPAD = device({ id: OTHER_DEVICE_ID, name: 'iPad' });
  const unlockSwitch = (renderer: ReactTestRenderer, id: string) =>
    switchIn(marked(renderer, 'data-device-unlock-switch', id)[0]);
  const noteOf = (renderer: ReactTestRenderer, id: string): string =>
    marked(renderer, 'data-device-unlock-note', id)[0]?.children.join('') ?? '';
  const REMOTE = { hostLocal: false } as const;

  it('shows every device its own switch, a record that says nothing reading as on', () => {
    // Arrange, Act
    const renderer = card({
      view: view({ devices: [device({ unlock: false, form: 'phone' }), IPAD] }),
    });

    // Assert
    should(unlockSwitch(renderer, DEVICE_ID)?.props['aria-checked']).equal(false);
    should(unlockSwitch(renderer, OTHER_DEVICE_ID)?.props['aria-checked']).equal(true);
    should(marked(renderer, 'data-paired-device-form', DEVICE_ID)[0]?.children.join('')).equal('Phone');
    should(marked(renderer, 'data-paired-device-form', OTHER_DEVICE_ID)[0]?.children.join('')).equal('Laptop');
    expect(noteOf(renderer, DEVICE_ID)).toContain('Off: its own screen lock is the check.');
  });

  it('says what a press means: turning it off is a patch, turning it on is a patch, and neither carries a credential', () => {
    // Arrange
    const asked: [string, DeviceUnlockPatch][] = [];
    const renderer = card({
      view: view({ devices: [device({ unlock: false }), IPAD] }),
      onChangeDeviceUnlock: (id, patch) => asked.push([id, patch]),
    });

    // Act
    run(() => unlockSwitch(renderer, DEVICE_ID)?.props.onClick());
    run(() => unlockSwitch(renderer, OTHER_DEVICE_ID)?.props.onClick());

    // Assert
    should(asked).deepEqual([
      [DEVICE_ID, { unlock: true }],
      [OTHER_DEVICE_ID, { unlock: false }],
    ]);
  });

  it('at the machine, turning any device off is offered with no sentence about it', () => {
    // Arrange, Act
    const renderer = card({ view: view({ devices: [device(), IPAD] }) });

    // Assert
    should(unlockSwitch(renderer, OTHER_DEVICE_ID)?.props.disabled).equal(false);
    expect(noteOf(renderer, OTHER_DEVICE_ID)).not.toContain('passkey.');
    expect(noteOf(renderer, OTHER_DEVICE_ID)).not.toContain('Turning this off');
  });

  it('remotely, only this device may turn its own off, and it says the passkey will be asked for', () => {
    // Arrange, Act
    const renderer = card({ view: view({ ...REMOTE, devices: [device(), IPAD] }) });

    // Assert — a row that would be refused is dead, and says who can do it instead.
    should(unlockSwitch(renderer, DEVICE_ID)?.props.disabled).equal(false);
    expect(noteOf(renderer, DEVICE_ID)).toContain('Turning it off asks for your passkey.');
    should(unlockSwitch(renderer, OTHER_DEVICE_ID)?.props.disabled).equal(true);
    expect(noteOf(renderer, OTHER_DEVICE_ID)).toContain('done at the machine, or on that device with its own passkey');
  });

  it("remotely, turning another device's unlock ON stays live: a narrowing is free", () => {
    // Arrange, Act
    const renderer = card({ view: view({ ...REMOTE, devices: [device(), { ...IPAD, unlock: false }] }) });

    // Assert
    should(unlockSwitch(renderer, OTHER_DEVICE_ID)?.props.disabled).equal(false);
  });

  it('shows a refusal of the change on the device it was for', () => {
    // Arrange, Act
    const renderer = card({
      view: view({ devices: [device(), IPAD] }),
      grantFailure: { deviceId: OTHER_DEVICE_ID, failure: { message: 'needs your passkey', code: 'grant_forbidden' } },
    });

    // Assert
    should(marked(renderer, 'data-device-grant-failure', OTHER_DEVICE_ID)).have.length(1);
    should(marked(renderer, 'data-device-grant-failure', DEVICE_ID)).be.empty();
  });
});

/** A client that answers each route from the fixtures, and records what was asked. */
function fakeClient(world: {
  readonly devices?: PairedDevicesView;
  readonly mintFailure?: unknown;
  readonly readFailure?: unknown;
  readonly revokeFailure?: unknown;
  readonly grantFailure?: unknown;
  readonly patches?: { readonly deviceId: string; readonly body: DeviceGrantsPatch }[];
  readonly unlocks?: { readonly deviceId: string; readonly body: DeviceUnlockPatch }[];
  readonly mintBodies?: string[];
  readonly calls?: string[];
  readonly rules?: unknown;
}): PairingClientFactory {
  let current = world.devices ?? view();
  return async () => ({
    request: async (path, schema, init) => {
      const method = init?.method ?? 'GET';
      world.calls?.push(`${method} ${path}`);
      if (path === '/v1/pair/devices' && method === 'GET') {
        if (world.readFailure !== undefined) throw world.readFailure;
        return schema.parse(current);
      }
      if (path.endsWith('/grants') && method === 'PATCH') {
        const deviceId = decodeURIComponent(path.slice('/v1/pair/devices/'.length, -'/grants'.length));
        if (world.grantFailure !== undefined) throw world.grantFailure;
        const body = JSON.parse(String(init?.body)) as DeviceGrantsPatch;
        world.patches?.push({ deviceId, body });
        // The daemon answers with the WHOLE view, which is what the panel must render — not its own guess.
        current = {
          ...current,
          devices: current.devices.map(candidate =>
            candidate.id === deviceId
              ? {
                  ...candidate,
                  grants: Object.fromEntries(
                    CAPABILITY_NAMES.map(capability => [
                      capability,
                      { ...candidate.grants[capability], ...body[capability] },
                    ]),
                  ) as CapabilityGrants,
                }
              : candidate,
          ),
        };
        return schema.parse(current);
      }
      if (path.endsWith('/unlock') && method === 'PATCH') {
        const deviceId = decodeURIComponent(path.slice('/v1/pair/devices/'.length, -'/unlock'.length));
        if (world.grantFailure !== undefined) throw world.grantFailure;
        const body = JSON.parse(String(init?.body)) as DeviceUnlockPatch;
        world.unlocks?.push({ deviceId, body });
        current = {
          ...current,
          devices: current.devices.map(candidate =>
            candidate.id === deviceId
              ? { ...candidate, ...(body.unlock === undefined ? {} : { unlock: body.unlock }) }
              : candidate,
          ),
        };
        return schema.parse(current);
      }
      if (path === '/v1/pair/code' && method === 'POST') {
        world.mintBodies?.push(String(init?.body));
        if (world.mintFailure !== undefined) throw world.mintFailure;
        return schema.parse(minted());
      }
      if (path.startsWith('/v1/pair/code/') && method === 'DELETE') {
        if (world.revokeFailure !== undefined) throw world.revokeFailure;
        return schema.parse({ pairingId: PAIRING_ID, status: 'expired', expiresAt: minted().expiresAt });
      }
      if (path.startsWith('/v1/pair/devices/') && method === 'DELETE') {
        if (world.revokeFailure !== undefined) throw world.revokeFailure;
        // The machine remembers: the read that follows a revoke hears the list the revoke left.
        current = { ...current, devices: [], hostLocal: true, mayWiden: MAY_WIDEN };
        return schema.parse(current);
      }
      if (path === '/v1/sign-in-rules' && world.rules !== undefined) return schema.parse(world.rules);
      throw new Error(`unexpected request ${method} ${path}`);
    },
  });
}

/** The slot stand-in's shell has no set of locked machines; the real one does, and the page asks it. */
const NOTHING_LOCKED: readonly string[] = [];
function WithOpenMachine({ children }: { readonly children: ReactNode }) {
  const shell = useContext(ShellContext) as unknown as { runtime: object } | null;
  const value = { ...shell, runtime: { ...shell?.runtime, lockedDaemons: () => NOTHING_LOCKED } };
  return <ShellContext.Provider value={value as never}>{children}</ShellContext.Provider>;
}

describe('AddDeviceSurface device note slot', () => {
  it('offers the slot Accounts writes by the same name (the shell’s slot test pins the other side)', () => {
    should(DEVICE_NOTE_SLOT).equal('access.device-note');
  });

  const noteSlots = {
    'access.device-note': [
      {
        plugin: 'accounts',
        id: 'device-rule-note',
        view: (props: Record<string, unknown>) => <p data-slot-note={String(props.subject)}>note</p>,
      },
    ],
  };

  it('P125 mounts the plugins’ panels under each device’s row with that device as the subject, and no other', async () => {
    // Arrange
    let renderer: ReactTestRenderer | undefined;

    // Act
    await runAsync(async () => {
      renderer = render(
        <WithSlotPanels slots={noteSlots}>
          <WithOpenMachine>
            <AddDeviceSurface connection={connection()} createClient={fakeClient({})} />
          </WithOpenMachine>
        </WithSlotPanels>,
      );
    });

    // Assert
    const notes = marked(renderer as ReactTestRenderer, 'data-slot-note');
    should(notes.map(node => node.props['data-slot-note'])).deepEqual([DEVICE_ID]);
  });

  it('shows no note and no wrapper when no plugin places a panel, and revoke is unchanged', async () => {
    // Arrange
    const calls: string[] = [];
    let renderer: ReactTestRenderer | undefined;

    // Act
    await runAsync(async () => {
      renderer = render(
        <WithSlotPanels slots={{}}>
          <WithOpenMachine>
            <AddDeviceSurface connection={connection()} createClient={fakeClient({ calls })} />
          </WithOpenMachine>
        </WithSlotPanels>,
      );
    });
    await runAsync(async () =>
      marked(renderer as ReactTestRenderer, 'data-pair-revoke-device', DEVICE_ID)[0]?.props.onClick(),
    );
    await runAsync(async () =>
      marked(renderer as ReactTestRenderer, 'data-pair-revoke-device-confirm', DEVICE_ID)[0]?.props.onClick(),
    );

    // Assert
    should(marked(renderer as ReactTestRenderer, 'data-slot')).be.empty();
    should(calls).containEql(`DELETE /v1/pair/devices/${DEVICE_ID}`);
  });
});

describe('AddDeviceSurface', () => {
  it('reads the device list for the daemon it was given and then offers the button', async () => {
    // Arrange
    const calls: string[] = [];
    let renderer: ReactTestRenderer | undefined;

    // Act
    await runAsync(async () => {
      renderer = render(<AddDeviceSurface connection={connection()} createClient={fakeClient({ calls })} />);
    });

    // Assert
    // The linked hosts list is read once, beside the devices.
    should(calls).deepEqual(['GET /v1/pair/devices', 'GET /v1/hosts']);
    should(marked(renderer as ReactTestRenderer, 'data-pair-mint')).have.length(1);
  });

  it('mints, shows the code, and revokes it against the id the mint answered with', async () => {
    // Arrange
    const calls: string[] = [];
    let renderer: ReactTestRenderer | undefined;
    await runAsync(async () => {
      renderer = render(
        <AddDeviceSurface connection={connection()} createClient={fakeClient({ calls })} now={() => NOW} />,
      );
    });
    const surface = renderer as ReactTestRenderer;

    // Act
    await runAsync(async () => marked(surface, 'data-pair-mint')[0]?.props.onClick());
    const showed = marked(surface, 'data-pair-code').length;
    await runAsync(async () => marked(surface, 'data-pair-revoke-code')[0]?.props.onClick());
    await runAsync(async () => marked(surface, 'data-pair-revoke-code-confirm')[0]?.props.onClick());

    // Assert — and the code is gone from the screen once the machine has ended it.
    should(showed).equal(1);
    should(calls).deepEqual([
      'GET /v1/pair/devices',
      'GET /v1/hosts',
      'POST /v1/pair/code',
      `DELETE /v1/pair/code/${PAIRING_ID}`,
    ]);
    should(marked(surface, 'data-pair-code')).be.empty();
  });

  it('sends the form the person chose with the mint, starting from the prefill, never from the device itself', async () => {
    // Arrange
    const mintBodies: string[] = [];
    let renderer: ReactTestRenderer | undefined;
    await runAsync(async () => {
      renderer = render(
        <AddDeviceSurface
          connection={connection()}
          createClient={fakeClient({ mintBodies })}
          now={() => NOW}
          initialForm="phone"
        />,
      );
    });
    const surface = renderer as ReactTestRenderer;
    should(formRadio(surface, 'phone').props.checked).equal(true);

    // Act: mint on the prefill, then change the answer and mint again (after the first code is revoked).
    await runAsync(async () => marked(surface, 'data-pair-mint')[0]?.props.onClick());
    await runAsync(async () => marked(surface, 'data-pair-revoke-code')[0]?.props.onClick());
    await runAsync(async () => marked(surface, 'data-pair-revoke-code-confirm')[0]?.props.onClick());
    await runAsync(async () => formRadio(surface, 'laptop').props.onChange());
    await runAsync(async () => marked(surface, 'data-pair-mint')[0]?.props.onClick());

    // Assert
    should(mintBodies).eql(['{"form":"phone"}', '{"form":"laptop"}']);
  });

  it('changes one device’s unlock against its own route and draws the list the daemon answered with', async () => {
    // Arrange
    const unlocks: { deviceId: string; body: DeviceUnlockPatch }[] = [];
    let renderer: ReactTestRenderer | undefined;
    await runAsync(async () => {
      renderer = render(
        <AddDeviceSurface connection={connection()} createClient={fakeClient({ unlocks })} now={() => NOW} />,
      );
    });
    const surface = renderer as ReactTestRenderer;

    // Act
    await runAsync(async () => switchIn(marked(surface, 'data-device-unlock-switch', DEVICE_ID)[0])?.props.onClick());

    // Assert
    should(unlocks).eql([{ deviceId: DEVICE_ID, body: { unlock: false } }]);
    should(switchIn(marked(surface, 'data-device-unlock-switch', DEVICE_ID)[0])?.props['aria-checked']).equal(false);
  });

  it('keeps the switch where it was and says why when the machine refused the change', async () => {
    // Arrange
    const refusal = Object.assign(new Error('turning off the unlock needs a passkey confirmation'), {
      code: 'widen_step_up_required',
    });
    let renderer: ReactTestRenderer | undefined;
    await runAsync(async () => {
      renderer = render(
        <AddDeviceSurface
          connection={connection()}
          createClient={fakeClient({ grantFailure: refusal })}
          now={() => NOW}
        />,
      );
    });
    const surface = renderer as ReactTestRenderer;

    // Act
    await runAsync(async () => switchIn(marked(surface, 'data-device-unlock-switch', DEVICE_ID)[0])?.props.onClick());

    // Assert
    should(switchIn(marked(surface, 'data-device-unlock-switch', DEVICE_ID)[0])?.props['aria-checked']).equal(true);
    should(marked(surface, 'data-device-grant-failure', DEVICE_ID)).have.length(1);
  });

  it('keeps a code on screen when the revoke failed, because it is still live on the machine', async () => {
    // Hiding it would tell somebody a door was shut while it is open.
    // Arrange
    let renderer: ReactTestRenderer | undefined;
    await runAsync(async () => {
      renderer = render(
        <AddDeviceSurface
          connection={connection()}
          createClient={fakeClient({ revokeFailure: new Error('daemon unreachable') })}
          now={() => NOW}
        />,
      );
    });
    const surface = renderer as ReactTestRenderer;

    // Act
    await runAsync(async () => marked(surface, 'data-pair-mint')[0]?.props.onClick());
    await runAsync(async () => marked(surface, 'data-pair-revoke-code')[0]?.props.onClick());
    await runAsync(async () => marked(surface, 'data-pair-revoke-code-confirm')[0]?.props.onClick());

    // Assert
    should(marked(surface, 'data-pair-code')).have.length(1);
    should(marked(surface, 'data-pair-failure')).have.length(1);
  });

  it('drops the held code when the reader switches to another daemon', async () => {
    // A live credential must not cross the boundary everything else here is keyed by.
    // Arrange
    let renderer: ReactTestRenderer | undefined;
    await runAsync(async () => {
      renderer = render(<AddDeviceSurface connection={connection()} createClient={fakeClient({})} now={() => NOW} />);
    });
    const surface = renderer as ReactTestRenderer;
    await runAsync(async () => marked(surface, 'data-pair-mint')[0]?.props.onClick());
    should(marked(surface, 'data-pair-code')).have.length(1);

    // Act
    await runAsync(async () => {
      surface.update(
        <AddDeviceSurface
          connection={connection(`fy_daemon_${'z'.repeat(43)}`)}
          createClient={fakeClient({})}
          now={() => NOW}
        />,
      );
    });

    // Assert
    should(marked(surface, 'data-pair-code')).be.empty();
  });

  it('shows the daemon’s refusal instead of an empty machine when the list cannot be read', async () => {
    // An empty list over a daemon this browser could not reach would read as "my phone was unpaired",
    // which is exactly wrong.
    // Arrange
    const refusal = Object.assign(
      new Error('the operator of this machine has not granted the UI the use of device pairing.'),
      { code: 'grant_not_granted' },
    );
    let renderer: ReactTestRenderer | undefined;

    // Act
    await runAsync(async () => {
      renderer = render(
        <AddDeviceSurface connection={connection()} createClient={fakeClient({ readFailure: refusal })} />,
      );
    });
    const surface = renderer as ReactTestRenderer;

    // Assert
    should(marked(surface, 'data-pair-refusal')).have.length(1);
    should(marked(surface, 'data-pair-mint')).be.empty();
    expect(text(surface)).toContain('has not granted the UI the use of device pairing');
    expect(text(surface)).not.toContain('never restricted');
  });

  it('reports a failed mint without pretending a code exists', async () => {
    // Arrange
    let renderer: ReactTestRenderer | undefined;
    await runAsync(async () => {
      renderer = render(
        <AddDeviceSurface
          connection={connection()}
          createClient={fakeClient({ mintFailure: new Error('the daemon refused') })}
        />,
      );
    });
    const surface = renderer as ReactTestRenderer;

    // Act
    await runAsync(async () => marked(surface, 'data-pair-mint')[0]?.props.onClick());

    // Assert
    should(marked(surface, 'data-pair-code')).be.empty();
    should(marked(surface, 'data-pair-failure')).have.length(1);
  });

  it('replaces the list with the daemon’s answer when a device is revoked', async () => {
    // Arrange
    const calls: string[] = [];
    let renderer: ReactTestRenderer | undefined;
    await runAsync(async () => {
      renderer = render(<AddDeviceSurface connection={connection()} createClient={fakeClient({ calls })} />);
    });
    const surface = renderer as ReactTestRenderer;

    // Act
    await runAsync(async () => marked(surface, 'data-pair-revoke-device', DEVICE_ID)[0]?.props.onClick());
    await runAsync(async () => marked(surface, 'data-pair-revoke-device-confirm', DEVICE_ID)[0]?.props.onClick());

    // Assert
    should(calls).containEql(`DELETE /v1/pair/devices/${DEVICE_ID}`);
    should(marked(surface, 'data-paired-device')).be.empty();
  });

  it('sends no request on the first press of a revoke, says what happens, and Cancel leaves the device alone', async () => {
    // Arrange
    const calls: string[] = [];
    let renderer: ReactTestRenderer | undefined;
    await runAsync(async () => {
      renderer = render(<AddDeviceSurface connection={connection()} createClient={fakeClient({ calls })} />);
    });
    const surface = renderer as ReactTestRenderer;
    const before = calls.length;

    // Act
    await runAsync(async () => marked(surface, 'data-pair-revoke-device', DEVICE_ID)[0]?.props.onClick());

    // Assert — the press opened a question; nothing was sent.
    should(calls.length).equal(before);
    should(marked(surface, 'data-pair-revoke-device-confirming', DEVICE_ID)).have.length(1);
    expect(text(surface)).toContain('signs this browser out of this machine');

    // Act — Cancel closes it and still sends nothing.
    await runAsync(async () => marked(surface, 'data-pair-revoke-device-cancel', DEVICE_ID)[0]?.props.onClick());
    should(marked(surface, 'data-pair-revoke-device-confirming')).be.empty();
    should(calls.length).equal(before);
    should(marked(surface, 'data-paired-device')).have.length(1);
  });

  it('sends no request on the first press of Revoke now, and Cancel keeps the code live', async () => {
    // Arrange
    const calls: string[] = [];
    let renderer: ReactTestRenderer | undefined;
    await runAsync(async () => {
      renderer = render(
        <AddDeviceSurface connection={connection()} createClient={fakeClient({ calls })} now={() => NOW} />,
      );
    });
    const surface = renderer as ReactTestRenderer;
    await runAsync(async () => marked(surface, 'data-pair-mint')[0]?.props.onClick());
    const before = calls.length;

    // Act
    await runAsync(async () => marked(surface, 'data-pair-revoke-code')[0]?.props.onClick());

    // Assert
    should(calls.length).equal(before);
    should(marked(surface, 'data-pair-revoke-code-confirming')).have.length(1);
    await runAsync(async () => marked(surface, 'data-pair-revoke-code-cancel')[0]?.props.onClick());
    should(calls.length).equal(before);
    should(marked(surface, 'data-pair-code')).have.length(1);
  });

  it('keeps a device listed when its revoke failed, because it can still reach the machine', async () => {
    // The list is only ever replaced by the daemon's own answer. Dropping a row on a failed revoke would
    // tell somebody a phone had lost access while it still has it — the one direction that must not go
    // wrong here.
    // Arrange
    let renderer: ReactTestRenderer | undefined;
    await runAsync(async () => {
      renderer = render(
        <AddDeviceSurface
          connection={connection()}
          createClient={fakeClient({ revokeFailure: new Error('daemon unreachable') })}
        />,
      );
    });
    const surface = renderer as ReactTestRenderer;

    // Act
    await runAsync(async () => marked(surface, 'data-pair-revoke-device', DEVICE_ID)[0]?.props.onClick());
    await runAsync(async () => marked(surface, 'data-pair-revoke-device-confirm', DEVICE_ID)[0]?.props.onClick());

    // Assert
    should(marked(surface, 'data-paired-device')).have.length(1);
    should(marked(surface, 'data-pair-failure')).have.length(1);
  });

  it('sends the partial patch through the client, renders the view the daemon answered with, and not its own guess', async () => {
    // Arrange
    const calls: string[] = [];
    const patches: { readonly deviceId: string; readonly body: DeviceGrantsPatch }[] = [];
    let renderer: ReactTestRenderer | undefined;
    await runAsync(async () => {
      renderer = render(<AddDeviceSurface connection={connection()} createClient={fakeClient({ calls, patches })} />);
    });
    const surface = renderer as ReactTestRenderer;

    // Act — configure on also turns use on, in one request.
    await runAsync(async () =>
      switchIn(marked(surface, 'data-device-grant', `${DEVICE_ID}:terminal.configure`)[0])?.props.onClick(),
    );

    // Assert
    should(calls).containEql(`PATCH /v1/pair/devices/${DEVICE_ID}/grants`);
    should(patches).deepEqual([{ deviceId: DEVICE_ID, body: { terminal: { use: true, configure: true } } }]);
    should(switchIn(marked(surface, 'data-device-grant', `${DEVICE_ID}:terminal.use`)[0])?.props['aria-checked']).equal(
      true,
    );
    should(
      switchIn(marked(surface, 'data-device-grant', `${DEVICE_ID}:terminal.configure`)[0])?.props['aria-checked'],
    ).equal(true);
  });

  it('turns configure off with use, and re-reads nothing it was not told', async () => {
    // Arrange
    const patches: { readonly deviceId: string; readonly body: DeviceGrantsPatch }[] = [];
    const wide = view({ devices: [device({ grants: grantsOf({ terminal: { use: true, configure: true } }) })] });
    let renderer: ReactTestRenderer | undefined;
    await runAsync(async () => {
      renderer = render(
        <AddDeviceSurface connection={connection()} createClient={fakeClient({ devices: wide, patches })} />,
      );
    });
    const surface = renderer as ReactTestRenderer;

    // Act
    await runAsync(async () =>
      switchIn(marked(surface, 'data-device-grant', `${DEVICE_ID}:terminal.use`)[0])?.props.onClick(),
    );

    // Assert
    should(patches[0]?.body).deepEqual({ terminal: { use: false, configure: false } });
    should(
      switchIn(marked(surface, 'data-device-grant', `${DEVICE_ID}:terminal.configure`)[0])?.props['aria-checked'],
    ).equal(false);
  });

  it('shows a refused change inline on its device and leaves every switch as the daemon last said', async () => {
    // Arrange
    const refusal = Object.assign(
      new Error(
        'terminal.use can only be turned on from a device that holds it: run `fy device grant <device> terminal --use`.',
      ),
      { code: 'grant_forbidden' },
    );
    let renderer: ReactTestRenderer | undefined;
    await runAsync(async () => {
      renderer = render(
        <AddDeviceSurface connection={connection()} createClient={fakeClient({ grantFailure: refusal })} />,
      );
    });
    const surface = renderer as ReactTestRenderer;

    // Act
    await runAsync(async () =>
      switchIn(marked(surface, 'data-device-grant', `${DEVICE_ID}:terminal.use`)[0])?.props.onClick(),
    );

    // Assert
    should(marked(surface, 'data-device-grant-failure', DEVICE_ID)).have.length(1);
    expect(text(surface)).toContain('can only be turned on from a device that holds it');
    should(switchIn(marked(surface, 'data-device-grant', `${DEVICE_ID}:terminal.use`)[0])?.props['aria-checked']).equal(
      false,
    );
    // And the next attempt clears the old sentence before it asks again.
    await runAsync(async () =>
      switchIn(marked(surface, 'data-device-grant', `${DEVICE_ID}:fleet.use`)[0])?.props.onClick(),
    );
    should(marked(surface, 'data-device-grant-failure')).have.length(1);
  });

  it('does nothing before the list has loaded, because there is no view to change', async () => {
    // Arrange — a client that never resolves leaves nothing on screen to press; the loading state has no switch.
    const pending: PairingClientFactory = () => new Promise(() => {});
    let renderer: ReactTestRenderer | undefined;

    // Act
    await runAsync(async () => {
      renderer = render(<AddDeviceSurface connection={connection()} createClient={pending} />);
    });

    // Assert
    should(marked(renderer as ReactTestRenderer, 'data-device-grant')).be.empty();
  });

  it('P102 keeps a minted code in component state only: nothing in storage, the address or the console', async () => {
    // Arrange — every place a code could outlive the panel, watched.
    localStorage.clear();
    sessionStorage.clear();
    const logged: unknown[] = [];
    const levels = ['log', 'info', 'debug', 'warn', 'error'] as const;
    const originals = levels.map(level => console[level]);
    for (const level of levels) console[level] = (...args: unknown[]) => void logged.push(args);
    let renderer: ReactTestRenderer | undefined;
    try {
      await runAsync(async () => {
        renderer = render(<AddDeviceSurface connection={connection()} createClient={fakeClient({})} now={() => NOW} />);
      });
      const surface = renderer as ReactTestRenderer;

      // Act
      await runAsync(async () => marked(surface, 'data-pair-mint')[0]?.props.onClick());

      // Assert — on screen, and nowhere else.
      expect(text(surface)).toContain('7F3K-Q2ND');
      should(localStorage.length).equal(0);
      should(sessionStorage.length).equal(0);
      expect(globalThis.location.href).not.toContain('7F3K-Q2ND');
      expect(JSON.stringify(logged)).not.toContain('7F3K-Q2ND');
    } finally {
      levels.forEach((level, index) => {
        console[level] = originals[index] as (typeof console)[typeof level];
      });
    }
  });

  it('says it is still reading rather than showing an empty machine', async () => {
    // Arrange — a client that never resolves, which is what a slow daemon looks like.
    const pending: PairingClientFactory = () => new Promise(() => {});
    let renderer: ReactTestRenderer | undefined;

    // Act
    await runAsync(async () => {
      renderer = render(<AddDeviceSurface connection={connection()} createClient={pending} />);
    });

    // Assert
    expect(text(renderer as ReactTestRenderer)).toContain('Reading which devices may reach this machine');
  });
});

describe('where a refusal stands on the Add a device card', () => {
  it('stands right under the Add a device button, before the list of devices, so a press never seems to do nothing', () => {
    const renderer = card({
      failure: { message: 'This computer has 32 devices, the most it can hold.', code: 'pairing_not_possible' },
    });
    // Every marked node, in the order it is drawn: the button, then the sentence, then the devices list's own group.
    const order = renderer.root
      .findAll(
        node =>
          typeof node.type === 'string' &&
          (node.props['data-pair-mint'] !== undefined ||
            node.props['data-pair-failure'] !== undefined ||
            node.props['data-pair-failure-place'] !== undefined),
      )
      .map(node => (node.props['data-pair-mint'] !== undefined ? 'button' : 'sentence'));
    expect(order[0]).toBe('button');
    expect(order.slice(1).every(each => each === 'sentence')).toBe(true);
    const text = JSON.stringify(renderer.toJSON());
    expect(text.indexOf('data-pair-failure')).toBeGreaterThan(text.indexOf('data-pair-mint'));
    expect(text.indexOf('data-pair-failure')).toBeLessThan(text.indexOf('may reach this machine'));
  });
});

/** What a person reads inside one node: its text, the pieces of it joined. */
const textIn = (node: ReactTestInstance | undefined): string =>
  node === undefined ? '' : node.children.map(child => (typeof child === 'string' ? child : textIn(child))).join('');

describe('AddDeviceSurface, opened for a ferret’s ask', () => {
  const ASK = { id: 'ask1', name: 'anna’s phone', askedRights: 'full' } as const;
  const OTHER = { id: 'ask2', name: 'the old tablet', askedRights: 'limited' } as const;

  const surfaceFor = async (ask: typeof ASK | typeof OTHER, client: PairingClientFactory) => {
    let renderer: ReactTestRenderer | undefined;
    await runAsync(async () => {
      renderer = render(
        <AddDeviceSurface
          connection={connection()}
          createClient={client}
          now={() => NOW}
          initialForm="phone"
          ask={ask}
        />,
      );
    });
    return renderer as ReactTestRenderer;
  };

  it('starts on limited whatever was asked, names the ferret’s words as its own, and shows no code before the press', async () => {
    const surface = await surfaceFor(ASK, fakeClient({}));
    should(formRadio(surface, 'limited').props.checked).equal(true);
    should(formRadio(surface, 'full').props.checked).equal(false);
    const note = marked(surface, 'data-pair-ask-note')[0];
    should(textIn(note)).containEql('anna’s phone');
    should(textIn(note)).containEql('asked for full rights');
    should(marked(surface, 'data-pair-code')).be.empty();
    should(marked(surface, 'data-pair-url')).be.empty();
  });

  it('A8 sends the rights chosen and the ask with the first press; the next press, after the code ended, goes without the ask and keeps the rights', async () => {
    const mintBodies: string[] = [];
    const surface = await surfaceFor(ASK, fakeClient({ mintBodies }));
    await runAsync(async () => marked(surface, 'data-pair-mint')[0]?.props.onClick());
    await runAsync(async () => marked(surface, 'data-pair-revoke-code')[0]?.props.onClick());
    await runAsync(async () => marked(surface, 'data-pair-revoke-code-confirm')[0]?.props.onClick());
    // Made, ended: the screen stands there again, says the ask is answered, and the next code is the person's own.
    should(textIn(marked(surface, 'data-pair-ask-note')[0])).containEql('That ask is answered');
    await runAsync(async () => marked(surface, 'data-pair-mint')[0]?.props.onClick());
    should(mintBodies).eql(['{"form":"phone","grants":"limited","ask":"ask1"}', '{"form":"phone","grants":"limited"}']);
  });

  it('A9 an ask that ran out while the screen stood is no dead end: the next press is the person’s own, with the rights still sent', async () => {
    const mintBodies: string[] = [];
    const inner = fakeClient({ mintBodies });
    let refused = false;
    const client: PairingClientFactory = async given => {
      const base = await inner(given);
      return {
        request: async (path, schema, init) => {
          if (path === '/v1/pair/code' && init?.method === 'POST' && !refused) {
            refused = true;
            mintBodies.push(String(init.body));
            throw Object.assign(new Error('that ask is not open any more'), { code: 'pair_ask_closed', status: 409 });
          }
          return await base.request(path, schema, init);
        },
      };
    };
    const surface = await surfaceFor(ASK, client);
    await runAsync(async () => formRadio(surface, 'full').props.onChange());
    await runAsync(async () => marked(surface, 'data-pair-mint')[0]?.props.onClick());
    await runAsync(async () => marked(surface, 'data-pair-mint')[0]?.props.onClick());
    should(mintBodies).eql(['{"form":"phone","grants":"full","ask":"ask1"}', '{"form":"phone","grants":"full"}']);
    should(marked(surface, 'data-pair-code')).have.length(1);
  });
});
