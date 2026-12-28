import { describe, it } from 'bun:test';
import should from 'should';
import { endsAtOnce } from '../../src/lib/entry/route.ts';

describe('which command ends the process at once', () => {
  it('is `agenda all` and no other, whatever its exit code, so a long output of any other command still reaches a slow reader whole', () => {
    should(endsAtOnce(['agenda', 'all'])).equal(true);
    for (const other of [
      ['agenda', 'ls'],
      ['agenda'],
      ['topic', 'ls'],
      ['logs', 'f1', '--turn', '1'],
      ['screenshot'],
      [],
    ])
      should(endsAtOnce(other)).equal(false);
  });
});
