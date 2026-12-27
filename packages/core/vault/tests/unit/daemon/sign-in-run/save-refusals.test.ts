import { describe, it } from 'bun:test';
import should from 'should';
import { neverSaved } from '../../../../daemon/lib/inputs/save-refusals.ts';

const held = (kind: 'terminal' | 'page', matchKey: string | undefined) =>
  ({ matchKey, request: { target: { kind, key: 'k' } } }) as unknown as Parameters<typeof neverSaved>[0];

describe('what is never kept from a card', () => {
  it('should refuse sudo, su, doas, ssh and a disk tool on a terminal card', () => {
    for (const program of ['sudo', 'su', 'doas', 'ssh', 'scp', 'sftp', 'cryptsetup'])
      should(neverSaved(held('terminal', `${program}@studio-box`))).equal(true);
  });

  it('should leave another proved program, an unproved one and a page alone', () => {
    should(neverSaved(held('terminal', 'git@studio-box'))).equal(false);
    should(neverSaved(held('terminal', undefined))).equal(false);
    should(neverSaved(held('page', 'login.example.com'))).equal(false);
  });
});
