import { describe, expect, test } from 'bun:test';
import { type LaunchPart, LaunchParts } from '@ferretry/core-ferrets/contract';
import { SHOWN_COMMANDS } from '../../contract/shown-commands.ts';
import { buildHooks } from '../../daemon/lib/hooks.ts';
import manifest from '../../manifest.ts';

/** What the plugin itself hands to a launch, as it is wired. */
const partsFor = async (role: 'lead' | 'helper'): Promise<readonly LaunchPart[]> => {
  const [given] = buildHooks({ rebuild: {} } as never)['launch.parts']();
  return (await given?.item.parts({ role } as never)) ?? [];
};

describe('what a lead reads again of its loop after a compaction', () => {
  test('the plugin gives the line itself, so it goes when Loops is off', async () => {
    expect(manifest.hooks?.takes?.some(take => take.hook.name === LaunchParts.name)).toBe(true);
    expect(await partsFor('lead')).toHaveLength(1);
  });

  test('a ferret of the loop gets none: it has its whole order from its start', async () => {
    expect(await partsFor('helper')).toEqual([]);
  });

  test('it names a command that exists, and holds nothing that ends the quotes it is printed in', async () => {
    const [line] = await partsFor('lead');
    const text = JSON.stringify(line);
    expect(text).toContain(SHOWN_COMMANDS.roundStatus('<task id>'));
    expect(text).not.toMatch(/['%]/u);
  });
});
