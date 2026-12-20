import { describe, expect, test } from 'bun:test';
import { link, session } from '@ferretry/kernel/host';
import type { Instant } from '@ferretry/std';
import type { AuditDraft, LinkedHost } from '../../../contract/index.ts';
import { linkAdmission } from '../../../daemon/lib/hosts/admit.ts';
import { linkMode } from '../../../daemon/lib/hosts/link-mode.ts';
import { type HostList, HostRegistry, type HostStore } from '../../../daemon/lib/hosts/registry.ts';
import { makeRig, newHostKey, until } from '../../support/link-rig.ts';

const NOW = '2026-12-19T00:00:00.000Z' as Instant;
const appSession = (): string => session.toBase64Url(crypto.getRandomValues(new Uint8Array(16)));

/** The registry over an in-memory store, with every audit row kept. */
function world() {
  let stored: HostList = { hosts: [], revoked: [] };
  const store: HostStore = {
    read: async () => stored,
    write: async list => {
      stored = list;
    },
  };
  const audit: AuditDraft[] = [];
  let ids = 0;
  const registry = new HostRegistry({
    store,
    clock: { now: () => NOW, nowMs: () => Date.parse(NOW) },
    newId: () => {
      ids += 1;
      return `host-${ids}`;
    },
    audit: async draft => {
      audit.push(draft);
    },
  });
  const admission = linkAdmission({
    registry,
    build: () => 'abc' as never,
    welcome: () => {
      throw new Error('no hello in this suite');
    },
  });
  return { registry, audit, admission };
}

describe('a linked host over the real link session', () => {
  test('a paired host opens a link, and revoking it ends the LIVE link at once', async () => {
    // Arrange
    const { registry, audit, admission } = world();
    const key = await newHostKey();
    const enrolled = await registry.enroll({ name: 'build box', key: key.spki });
    if (!enrolled.ok) throw new Error('not paired');
    const rig = await makeRig(linkMode(registry), open => admission.admit(open));
    const { client, ended } = await rig.client();
    let toldRevoked = 0;
    const opened = await link.openHostLink(
      client,
      { linkId: enrolled.host.id, sign: key.sign },
      appSession(),
      () => (toldRevoked += 1),
    );
    if (!opened.ok) throw new Error(`the link did not open: ${opened.reason}`);
    let hostSawClose = false;
    opened.link.onClose(() => (hostSawClose = true));
    expect(rig.accepted).toHaveLength(1);

    // Act
    const outcome = await registry.revoke(enrolled.host.id, { kind: 'host' });
    await until(() => hostSawClose, 'the host side of the link closing');

    // Assert
    expect(outcome).toBe('revoked');
    // The revoke (4406) is sealed inside the channel; the carrier closes as any ended session does.
    expect(toldRevoked).toBe(1);
    expect(ended()?.code).toBe(session.RELAY_SESSION_CONCLUDED_CLOSE_CODE);
    expect(audit.map(row => [row.event, (row.actor as { kind: string }).kind, row.outcome])).toEqual([
      ['host.paired', 'linked-host', 'succeeded'],
      ['host.revoked', 'host', 'succeeded'],
    ]);
  });

  test('a revoked host key, and a key nobody paired, are both refused, and only the revoked one is told so', async () => {
    // Arrange
    const { registry, admission } = world();
    const revoked = await newHostKey();
    const stranger = await newHostKey();
    const enrolled = await registry.enroll({ name: 'old box', key: revoked.spki });
    if (!enrolled.ok) throw new Error('not paired');
    await registry.revoke(enrolled.host.id, { kind: 'host' });
    const rig = await makeRig(linkMode(registry), open => admission.admit(open));

    // Act
    let told = 0;
    const asRevoked = await link.openHostLink(
      (await rig.client()).client,
      { linkId: enrolled.host.id, sign: revoked.sign },
      appSession(),
      () => (told += 1),
    );
    const asStranger = await link.openHostLink(
      (await rig.client()).client,
      { linkId: 'host-99', sign: stranger.sign },
      appSession(),
      () => (told += 1),
    );

    // Assert
    expect(asRevoked.ok).toBe(false);
    expect(asStranger.ok).toBe(false);
    expect(rig.accepted).toHaveLength(0);
    expect(told).toBe(1);
  });

  test('a paired id signed with ANOTHER key does not open a link', async () => {
    // Arrange
    const { registry, admission } = world();
    const real = await newHostKey();
    const impostor = await newHostKey();
    const enrolled = await registry.enroll({ name: 'box', key: real.spki });
    if (!enrolled.ok) throw new Error('not paired');
    const rig = await makeRig(linkMode(registry), open => admission.admit(open));

    // Act
    const opened = await link.openHostLink(
      (await rig.client()).client,
      { linkId: enrolled.host.id, sign: impostor.sign },
      appSession(),
    );

    // Assert
    expect(opened.ok).toBe(false);
    expect(rig.accepted).toHaveLength(0);
  });

  test('each reconnect of one host gets its own forward name', async () => {
    // Arrange
    const { registry, admission } = world();
    const key = await newHostKey();
    const enrolled = await registry.enroll({ name: 'box', key: key.spki });
    if (!enrolled.ok) throw new Error('not paired');
    const rig = await makeRig(linkMode(registry), open => admission.admit(open));

    // Act
    for (let attempt = 0; attempt < 2; attempt += 1)
      await link.openHostLink((await rig.client()).client, { linkId: enrolled.host.id, sign: key.sign }, appSession());
    const names = rig.accepted.map(accepted => admission.forwardName(accepted.open));

    // Assert
    expect(names).toHaveLength(2);
    expect(names[0]).toStartWith(`${enrolled.host.id}.`);
    expect(names[0]).not.toBe(names[1]);
  });
});
