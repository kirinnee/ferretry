import { describe, expect, test } from 'bun:test';
import { settleUnknownHosts } from '../../../../daemon/lib/remote/index.ts';

function rig(over: { machines?: string[]; known?: () => Promise<readonly string[] | undefined> | undefined } = {}) {
  const revoked: string[] = [];
  const said: string[] = [];
  const deps = {
    machines: () => over.machines ?? ['h1', 'h2', 'h1'],
    known: over.known ?? (async () => ['h1']),
    revoked: async (host: string) => void revoked.push(host),
    say: (line: string) => void said.push(line),
  };
  return { deps, revoked, said };
}

describe('a revoke nobody heard', () => {
  test('a machine a record names that Gate does not know is settled as revoked, once', async () => {
    const { deps, revoked } = rig();
    expect(await settleUnknownHosts(deps)).toEqual(['h2']);
    expect(revoked).toEqual(['h2']);
  });

  test('every named machine Gate knows is left alone', async () => {
    const { deps, revoked } = rig({ known: async () => ['h1', 'h2'] });
    expect(await settleUnknownHosts(deps)).toEqual([]);
    expect(revoked).toEqual([]);
  });

  test('with no record on another machine Gate is not even asked', async () => {
    let asked = 0;
    const { deps } = rig({
      machines: [],
      known: async () => {
        asked += 1;
        return [];
      },
    });
    expect(await settleUnknownHosts(deps)).toEqual([]);
    expect(asked).toBe(0);
  });

  test('a Gate that cannot say, fails, or has no such read settles nothing and says so', async () => {
    for (const known of [async () => undefined, async () => Promise.reject(new Error('down')), () => undefined]) {
      const { deps, revoked, said } = rig({ known });
      expect(await settleUnknownHosts(deps)).toEqual([]);
      expect(revoked).toEqual([]);
      expect(said).toEqual([
        'remote: Gate could not say which linked hosts it knows, so no ferret was settled as being on a revoked host',
      ]);
    }
  });
});
