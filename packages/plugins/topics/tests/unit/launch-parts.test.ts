import { describe, expect, test } from 'bun:test';
import { LaunchParts } from '@ferretry/core-ferrets/contract';
import daemon from '../../daemon/index.ts';
import { TOPICS_COMPACTION, topicsCompactionPart } from '../../daemon/launch-parts.ts';
import manifest from '../../manifest.ts';

describe('what a ferret reads again of its topics after a compaction', () => {
  test('the plugin gives the line itself, so it goes when topics are off', async () => {
    expect(manifest.hooks?.takes?.some(take => take.hook.name === LaunchParts.name)).toBe(true);
    const built = (daemon as unknown as { build: (ctx: unknown) => { hooks: Record<string, () => unknown> } }).build({
      needs: { asks: {}, ferrets: {} },
      uses: { conversation: { current: () => undefined } },
      kernel: { state: {}, clock: { now: () => '2026-12-26T20:00:00.000Z' }, log: { warn: () => undefined } },
    });
    const parts = built.hooks['launch.parts']?.() as { id: string; item: unknown }[];
    expect(parts.map(part => part.id)).toEqual(['topics-compaction', 'topics-modes']);
    expect(parts[0]?.item).toBe(topicsCompactionPart);
    // The second only names the texts a ferret with Topics off is not given; it adds no part of its own.
    const modes = parts[1]?.item as { parts: () => Promise<unknown[]>; without?: unknown; adopt?: unknown };
    expect(await modes.parts()).toEqual([]);
    expect(typeof modes.without).toBe('function');
    expect(typeof modes.adopt).toBe('function');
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
