import { describe, expect, test } from 'bun:test';
import { LaunchParts } from '@ferretry/core-ferrets/contract';
import daemon from '../../daemon/index.ts';
import { TOPICS_COMPACTION, topicsCompactionPart } from '../../daemon/launch-parts.ts';
import manifest from '../../manifest.ts';

describe('what a ferret reads again of its topics after a compaction', () => {
  test('the plugin gives the line itself, so it goes when topics are off', () => {
    expect(manifest.hooks?.takes?.some(take => take.hook.name === LaunchParts.name)).toBe(true);
    const built = (daemon as unknown as { build: (ctx: unknown) => { hooks: Record<string, () => unknown> } }).build({
      needs: { asks: {}, ferrets: {} },
      uses: { conversation: { current: () => undefined } },
      kernel: { state: {}, clock: { now: () => '2026-12-26T20:00:00.000Z' }, log: { warn: () => undefined } },
    });
    expect(built.hooks['launch.parts']?.()).toEqual([{ id: 'topics-compaction', item: topicsCompactionPart }]);
  });

  test('it speaks of topics alone, so it needs no condition: how an item is read is the line of the Agenda', () => {
    expect(JSON.stringify(TOPICS_COMPACTION)).not.toMatch(/agenda|\bitems?\b/iu);
  });

  test('a lead gets it, a helper does not', async () => {
    expect(await topicsCompactionPart.parts({ role: 'lead' } as never)).toEqual([
      { kind: 'compaction', ...TOPICS_COMPACTION },
    ]);
    expect(await topicsCompactionPart.parts({ role: 'helper' } as never)).toEqual([]);
  });
});
