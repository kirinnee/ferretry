import { describe, expect, test } from 'bun:test';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProcessEpoch } from '../../../contract/bus/index.ts';
import { realHostedAdapters } from '../../../host/hosted/adapters/real.ts';
import { TAILS_STATE_ENVIRONMENT } from '../../../host/hosted/lib/mount.ts';
import { BUILD, INSTANCE, OWNER, TAILS } from '../../unit/hosted/rig.ts';

describe('the real hosted adapters', () => {
  test('are this process, this platform and the sealed environment it was given; the build names the release', () => {
    const adapters = realHostedAdapters({
      release: '5.0.1',
      environment: { PATH: '/bin' },
      transcriptRoots: ['/h/.claude'],
    });
    expect(typeof adapters.planner).toBe('function');
    expect(adapters.transcriptRoots).toEqual(['/h/.claude']);
    expect(adapters.build).toMatch(/^[0-9a-f]{64}$/u);
    expect(adapters.build).not.toBe(
      realHostedAdapters({ release: undefined, environment: {}, transcriptRoots: [] }).build,
    );
  });

  test('plan a launch of the kind with the sealed environment plus what the kind adds', async () => {
    const adapters = realHostedAdapters({ release: undefined, environment: { PATH: '/bin' }, transcriptRoots: [] });
    const launched = {
      identity: { kind: TAILS.kind, owner: OWNER, instance: INSTANCE, epoch: 1 as ProcessEpoch },
      build: BUILD,
    };
    const plan = await adapters.planner(TAILS, { [TAILS_STATE_ENVIRONMENT]: '/state/tails' })(launched);
    expect(plan.env[TAILS_STATE_ENVIRONMENT]).toBe('/state/tails');
    expect(plan.env.PATH).toBe('/bin');
    expect(plan.argv).toContain('tails');
  });

  test('make the state folder private, parents included, and make it again without complaint', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hosted-real-'));
    const folder = join(root, 'state', 'tails');
    const adapters = realHostedAdapters({ release: undefined, environment: {}, transcriptRoots: [] });
    await adapters.makeFolder(folder);
    await adapters.makeFolder(folder);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
  });
});
