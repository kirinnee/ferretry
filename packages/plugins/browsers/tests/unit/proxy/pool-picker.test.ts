import { describe, it } from 'bun:test';
import should from 'should';
import { type PoolMember, pickPoolProxy } from '../../../daemon/proxy/pool-picker.ts';

const members = (...names: string[]): PoolMember[] => names.map(name => ({ name, usable: true }));
const request = (over: Partial<Parameters<typeof pickPoolProxy>[0]> = {}) => ({
  identity: 'work',
  mode: 'rotate' as const,
  named: undefined,
  last: undefined,
  members: members('a', 'b', 'c'),
  alive: async () => true,
  ...over,
});

describe('picking a pool proxy', () => {
  it('should rotate to the next entry and never repeat the last while another works', async () => {
    should(await pickPoolProxy(request())).eql({ kind: 'use', name: 'a' });
    should(await pickPoolProxy(request({ last: 'a' }))).eql({ kind: 'use', name: 'b' });
    should(await pickPoolProxy(request({ last: 'c' }))).eql({ kind: 'use', name: 'a' });
    should(await pickPoolProxy(request({ last: 'a', alive: async name => name !== 'b' }))).eql({
      kind: 'use',
      name: 'c',
    });
  });

  it('should rotate back to the last entry only when no other works, and wait when none does', async () => {
    const onlyA = async (name: string) => name === 'a';
    should(await pickPoolProxy(request({ last: 'a', alive: onlyA }))).eql({ kind: 'use', name: 'a' });
    const none = await pickPoolProxy(request({ alive: async () => false }));
    should(none.kind).equal('wait');
    should(members('a', 'b').map(member => member.usable)).eql([true, true]);
  });

  it('should skip an entry missing a secret when rotating', async () => {
    const pool: PoolMember[] = [
      { name: 'a', usable: false, why: 'x' },
      { name: 'b', usable: true },
    ];
    should(await pickPoolProxy(request({ members: pool }))).eql({ kind: 'use', name: 'b' });
  });

  it('should keep a sticky identity on its named entry, else the one it used last', async () => {
    should(await pickPoolProxy(request({ mode: 'sticky', named: 'b', last: 'a' }))).eql({ kind: 'use', name: 'b' });
    should(await pickPoolProxy(request({ mode: 'sticky', last: 'c' }))).eql({ kind: 'use', name: 'c' });
    should(await pickPoolProxy(request({ mode: 'sticky' }))).eql({ kind: 'use', name: 'a' });
  });

  it('should WAIT, never jump, when a sticky proxy is down, missing, or lacks a secret', async () => {
    const asked: string[] = [];
    const down = await pickPoolProxy(
      request({ mode: 'sticky', named: 'b', alive: async name => (asked.push(name), name !== 'b') }),
    );
    should(down.kind).equal('wait');
    should(down.kind === 'wait' && down.sentence).match(/"b" is not answering.*will not take another address/u);
    should(asked).eql(['b']);
    const gone = await pickPoolProxy(request({ mode: 'sticky', named: 'zz' }));
    should(gone.kind === 'wait' && gone.sentence).match(/"zz" is not in the pool/u);
    const pool: PoolMember[] = [
      { name: 'a', usable: false, why: 'needs the secret PROXY_A_PASS' },
      { name: 'b', usable: true },
    ];
    const secret = await pickPoolProxy(request({ mode: 'sticky', named: 'a', members: pool }));
    should(secret.kind === 'wait' && secret.sentence).match(/PROXY_A_PASS/u);
  });

  it('should wait on an empty pool', async () => {
    should((await pickPoolProxy(request({ members: [] }))).kind).equal('wait');
  });
});
