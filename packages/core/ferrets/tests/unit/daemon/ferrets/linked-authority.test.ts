import { describe, expect, test } from 'bun:test';
import { deviceStanding, ferretStanding, ownerStanding, wardenStanding } from '@ferretry/core-gate/contract/testing';
import { ok } from '@ferretry/std';
import { type FerretId, type FerretsApi, PERSON_ORIGIN } from '../../../../contract/index.ts';
import { holdsLinkedAuthority, mintLinkedAuthority } from '../../../../daemon/lib/ferrets/linked-authority.ts';
import { ferretsPort } from '../../../../daemon/lib/ferrets/port.ts';
import type { FerretsService } from '../../../../daemon/lib/ferrets/service.ts';
import type { BoundRemote } from '../../../../daemon/lib/remote/machine-acts.ts';
import { fixture } from '../../../support/daemon/last-snapshot-stop-fixture.ts';

const F1 = 'f1' as FerretId;
const request = { folder: 'work', by: 'owner', machine: 'h1' } as const;

describe('the authority to start on a linked machine', () => {
  test('is minted from an admitted person and from nobody else', () => {
    expect(holdsLinkedAuthority(mintLinkedAuthority(ownerStanding('cli')))).toBe(true);
    expect(holdsLinkedAuthority(mintLinkedAuthority(deviceStanding('phone')))).toBe(true);
    expect(mintLinkedAuthority(ferretStanding(F1))).toBeUndefined();
    expect(mintLinkedAuthority(wardenStanding('w1' as FerretId))).toBeUndefined();
  });

  test('cannot be spelled by a caller: a lookalike object is not one', () => {
    expect(holdsLinkedAuthority({})).toBe(false);
    expect(holdsLinkedAuthority({ kind: 'person' })).toBe(false);
    expect(holdsLinkedAuthority(undefined)).toBe(false);
    expect(holdsLinkedAuthority(structuredClone(mintLinkedAuthority(ownerStanding('cli'))))).toBe(false);
  });
});

describe('a start on a linked machine', () => {
  function seat() {
    const f = fixture();
    const seen: unknown[] = [];
    f.service.bindRemote(
      () =>
        ({
          start: async (...args: unknown[]) => {
            seen.push(args);
            return { ok: true, value: f.id };
          },
        }) as unknown as BoundRemote,
    );
    return { f, seen };
  }

  test('is refused when only a plugin’s own claim of a person stands behind it, and the machine is never asked', async () => {
    const { f, seen } = seat();
    for (const admission of [{}, { linked: {} }, { linked: { kind: 'person' } }] as never[]) {
      const result = await f.service.start(request, PERSON_ORIGIN, admission);
      expect(result.ok).toBe(false);
    }
    expect(seen).toEqual([]);
  });

  test('goes through with the authority an admitted person request minted', async () => {
    const { f, seen } = seat();
    const linked = mintLinkedAuthority(ownerStanding('ui'));
    expect(await f.service.start(request, PERSON_ORIGIN, { ...(linked === undefined ? {} : { linked }) })).toEqual({
      ok: true,
      value: f.id,
    });
    expect(seen).toHaveLength(1);
  });
});

describe('the plugin port', () => {
  test('refuses a start that names a machine, whoever it says it acts for, and reaches no service', async () => {
    const reached: unknown[] = [];
    const service = {
      start: async (...args: unknown[]) => (reached.push(args), ok(F1)),
    } as unknown as FerretsService;
    for (const consumer of ['board', 'lessons', 'warden', 'mailbox']) {
      const port: FerretsApi = ferretsPort(service, consumer);
      const result = await port.start(request, PERSON_ORIGIN);
      expect(result.ok).toBe(false);
      const gated = await port.start(request, PERSON_ORIGIN, { requestId: 'r1' });
      expect(gated.ok).toBe(false);
    }
    expect(reached).toEqual([]);
  });
});
