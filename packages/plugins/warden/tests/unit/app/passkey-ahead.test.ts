import { describe, expect, it } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { readPasskeyAsked } from '../../../app/lib/grants.ts';

/** What the machine says about this caller: the grants read. */
const machine = (
  grants: { governed: boolean; hostLocal: boolean; steppedUp: boolean } | 'broken',
  passkeys: unknown[] | 'broken',
) =>
  ({
    call: async (route: string) => {
      if (route === 'GET /v1/grants') {
        if (grants === 'broken') throw new Error('could not read');
        return { capabilities: [], ...grants };
      }
      throw new Error(`unexpected ${route}`);
    },
  }) as unknown as PluginClient;

describe('whether a save may ask this device for a passkey (said before the press)', () => {
  it('a governed device that is not at the host may be asked, stepped up or not', async () => {
    for (const steppedUp of [true, false]) {
      const asked = await readPasskeyAsked(machine({ governed: true, hostLocal: false, steppedUp }, []));
      expect(asked.asked).toBe(true);
    }
  });

  it('is never asked at the host, nor where the machine does not govern the caller', async () => {
    expect((await readPasskeyAsked(machine({ governed: true, hostLocal: true, steppedUp: false }, []))).asked).toBe(
      false,
    );
    expect((await readPasskeyAsked(machine({ governed: false, hostLocal: false, steppedUp: false }, []))).asked).toBe(
      false,
    );
  });

  it('says what it saw, booleans only, so a walk can read why a line is or is not there', async () => {
    const seen = (await readPasskeyAsked(machine({ governed: true, hostLocal: false, steppedUp: true }, []))).seen;
    expect(seen).toBe('governed=true host=false steppedUp=true');
  });

  it('reads the grants failing as no line, never as a throw', async () => {
    expect(await readPasskeyAsked(machine('broken', []))).toEqual({ asked: false, seen: 'unreadable' });
  });
});
