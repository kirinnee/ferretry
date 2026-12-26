import { describe, it } from 'bun:test';
import should from 'should';
import { nixPreview } from '../../../src/lib/update/preview-nix.ts';

describe('nixPreview', () => {
  const way = { kind: 'nix', bin: '/home/someone/.nix-profile/bin', entry: 'v5' } as const;

  it('runs the update of the entry the program came from, with the folder of this fy and its own time', () => {
    should(nixPreview(way, 1_800_000_000)).deepEqual({
      script: 'nix-update.sh',
      args: ['update', 'v5'],
      bin: '/home/someone/.nix-profile/bin',
      variables: { FY_UPDATE_STAMP: '1800000000' },
    });
  });

  it('names the entry as it is called, and can never ask for the way back', () => {
    for (const entry of ['v5', 'ferretry', 'my-fy', 'ferretry-1']) {
      const job = nixPreview({ ...way, entry }, 5);
      should(job.args).deepEqual(['update', entry]);
      should(job.args).not.containEql('back');
      should(job.script).equal('nix-update.sh');
    }
  });

  it('says nothing but the time of its own build to the script', () => {
    should(Object.keys(nixPreview(way, 7).variables)).deepEqual(['FY_UPDATE_STAMP']);
  });
});
