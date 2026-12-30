import { describe, expect, test } from 'bun:test';
import { deviceStanding, ferretStanding, ownerStanding, wardenStanding } from '@ferretry/core-gate/contract/testing';
import type { CallContext } from '@ferretry/kernel/contract';
import { ferretId } from '../../../../contract/testing/index.ts';
import { tagSetterOf } from '../../../../daemon/features/caller.ts';

const by = (standing: object) => tagSetterOf(standing as unknown as CallContext);

describe('who a tag is set by, from Gate’s standing', () => {
  test('the host, and a device by its id', () => {
    expect(by(ownerStanding())).toEqual({ by: 'host' });
    expect(by(deviceStanding('phone'))).toEqual({ by: 'device', device: 'phone' });
  });

  test('a ferret by its id, on its own token or behind the admin token', () => {
    expect(by(ferretStanding(ferretId('lead')))).toEqual({ by: 'agent', ferret: 'lead' });
    expect(by({ ...ownerStanding(), actor: 'agent' })).toMatchObject({ by: 'agent' });
  });

  test('the Warden, a connector and a call with no credential are never a person', () => {
    expect(by(wardenStanding(ferretId('warden')))).toMatchObject({ by: 'agent' });
    const connector = {
      credential: { kind: 'authenticated', tokenClass: 'connector', grant: 'g1' },
      actor: 'connector:g1',
    };
    expect(by(connector)).toEqual({ by: 'agent' });
    expect(by({})).toEqual({ by: 'agent' });
  });
});
