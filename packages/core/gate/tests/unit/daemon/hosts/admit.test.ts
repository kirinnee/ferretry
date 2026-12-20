import { describe, expect, test } from 'bun:test';
import {
  BUS_PROTOCOL,
  HELLO_REFUSALS,
  type BuildHash,
  type HelloFrame,
  type WelcomeFrame,
} from '@ferretry/kernel/contract/bus';
import type { CarrierKey, HolderId, LinkOpen, SessionId } from '@ferretry/kernel/contract';
import { linkAdmission } from '../../../../daemon/lib/hosts/admit.ts';
import { fakeWatch, keyN, world } from './support.ts';

const BUILD = 'a'.repeat(64) as BuildHash;
const WELCOME = { t: 'welcome' } as unknown as WelcomeFrame;
const open = (id: string, session = 's1'): LinkOpen => ({
  holder: id as HolderId,
  linkId: id,
  session: session as SessionId,
  carrier: 'direct' as CarrierKey,
});
const hello = (patch: Partial<HelloFrame> & { instance?: string } = {}): HelloFrame => ({
  t: 'hello',
  protocol: patch.protocol ?? BUS_PROTOCOL,
  build: patch.build ?? BUILD,
  identity: {
    kind: 'tails',
    owner: 'ferrets',
    instance: patch.instance ?? 'host-1',
    epoch: 1,
  } as unknown as HelloFrame['identity'],
});

async function paired() {
  const subject = world();
  await subject.registry.enroll({ name: 'box', key: keyN(1) });
  const admission = linkAdmission({ registry: subject.registry, build: () => BUILD, welcome: () => WELCOME });
  return { subject, admission };
}

describe('admitting a linked host', () => {
  test('a paired host is admitted with nothing recorded yet; an unknown one gets the one refusal', async () => {
    // Arrange
    const { subject, admission } = await paired();

    // Act
    const known = await admission.admit(open('host-1'));
    const unknown = await admission.admit(open('host-9'));

    // Assert
    expect([known, unknown]).toEqual([true, false]);
    expect(subject.audit.filter(row => row.event === 'host.linked')).toEqual([]);
  });

  test('a host that keeps coming back is recorded once per reason, and again after it linked', async () => {
    // Arrange
    const { subject, admission } = await paired();
    const stale = hello({ build: 'b'.repeat(64) as BuildHash });
    const rows = () =>
      subject.audit.filter(row => row.event === 'host.linked').map(row => [row.outcome, row.detail?.reason]);
    const tryTimes = async (times: number, said: ReturnType<typeof hello>) => {
      for (let at = 0; at < times; at += 1) {
        await admission.admit(open('host-1'));
        await admission.hello(open('host-1'), said);
      }
    };

    // Act
    await tryTimes(10, stale);
    const afterTen = rows();
    await tryTimes(3, { ...hello(), protocol: 2 as never });
    await tryTimes(1, hello());
    await tryTimes(2, stale);

    // Assert
    expect(afterTen).toEqual([['refused', 'host-build-mismatch']]);
    expect(rows()).toEqual([
      ['refused', 'host-build-mismatch'],
      ['refused', 'protocol-mismatch'],
      ['succeeded', undefined],
      ['refused', 'host-build-mismatch'],
    ]);
  });

  test('its hello is welcomed as the host the KEY proved, whatever the hello claims about itself', async () => {
    // Arrange
    const { subject, admission } = await paired();

    // Act
    const actual = await admission.hello(open('host-1'), hello());

    // Assert
    expect(actual).toEqual({ ok: true, welcome: WELCOME, principal: { kind: 'host', hostId: 'host-1' } });
    expect(subject.audit.at(-1)).toMatchObject({ event: 'host.linked', outcome: 'succeeded' });
  });

  test('a hello that names another instance than the key proved is refused', async () => {
    // Arrange
    const { subject, admission } = await paired();

    // Act
    const actual = await admission.hello(open('host-1'), hello({ instance: 'host-2' }));

    // Assert
    expect(actual).toEqual({ ok: false, code: 'unknown-host' });
    expect(subject.audit.at(-1)).toMatchObject({
      event: 'host.linked',
      outcome: 'refused',
      detail: { reason: 'unknown-host' },
    });
  });

  test('a host revoked since it linked is refused its hello', async () => {
    // Arrange
    const { subject, admission } = await paired();
    await subject.registry.revoke('host-1', { kind: 'host' });

    // Act
    const actual = await admission.hello(open('host-1'), hello());

    // Assert
    expect(actual).toEqual({ ok: false, code: 'unknown-host' });
  });

  test('a host on another build is told to update that machine, never negotiated with', async () => {
    // Arrange
    const { subject, admission } = await paired();

    // Act
    const actual = await admission.hello(open('host-1'), hello({ build: 'b'.repeat(64) as BuildHash }));

    // Assert
    expect(actual).toEqual({ ok: false, code: 'host-build-mismatch' });
    expect(HELLO_REFUSALS['host-build-mismatch']).toContain('Update that machine');
    expect(subject.audit.at(-1)).toMatchObject({ outcome: 'refused', detail: { reason: 'host-build-mismatch' } });
  });

  test('another bus protocol is refused as such', async () => {
    // Arrange
    const { admission } = await paired();

    // Act
    const actual = await admission.hello(open('host-1'), { ...hello(), protocol: 2 as never });

    // Assert
    expect(actual).toEqual({ ok: false, code: 'protocol-mismatch' });
  });

  test('a link is named by its host and its own incarnation', async () => {
    // Arrange
    const { subject, admission } = await paired();
    subject.registry.watch('host-1', fakeWatch('s1'));

    // Act + Assert
    expect(admission.forwardName(open('host-1', 's1'))).toStartWith('host-1.');
    expect(admission.forwardName(open('host-1', 's2'))).toBeUndefined();
  });
});
