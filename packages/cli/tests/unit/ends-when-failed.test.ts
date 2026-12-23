import { describe, it } from 'bun:test';
import should from 'should';
import { endsWhenFailed } from '../../src/lib/entry/route.ts';

describe('which failed command ends the process at once', () => {
  it('is `agenda all` and no other, so a long output of any other command still reaches a slow reader whole', () => {
    should(endsWhenFailed(['agenda', 'all'])).equal(true);
    for (const other of [
      ['agenda', 'ls'],
      ['agenda'],
      ['topic', 'ls'],
      ['logs', 'f1', '--turn', '1'],
      ['screenshot'],
      [],
    ])
      should(endsWhenFailed(other)).equal(false);
  });
});
