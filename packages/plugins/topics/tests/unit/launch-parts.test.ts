import { describe, expect, test } from 'bun:test';
import { LaunchParts } from '@ferretry/core-ferrets/contract';
import daemon from '../../daemon/index.ts';
import { TOPICS_COMPACTION, topicsCompactionPart } from '../../daemon/launch-parts.ts';
import manifest from '../../manifest.ts';

describe('what a ferret reads again of its topics after a compaction', () => {
  test('the plugin gives the line itself, so it goes when topics are off', () => {
    expect(manifest.hooks?.takes?.some(take => take.hook.name === LaunchParts.name)).toBe(true);
    const built = (daemon as unknown as { build: (ctx: unknown) => { hooks: Record<string, () => unknown> } }).build({
      needs: { asks: {} },
    });
    expect(built.hooks['launch.parts']?.()).toEqual([{ id: 'topics-compaction', item: topicsCompactionPart }]);
  });

  test('a lead gets it, a helper does not', async () => {
    expect(await topicsCompactionPart.parts({ role: 'lead' } as never)).toEqual([
      { kind: 'compaction', ...TOPICS_COMPACTION },
    ]);
    expect(await topicsCompactionPart.parts({ role: 'helper' } as never)).toEqual([]);
  });
});
