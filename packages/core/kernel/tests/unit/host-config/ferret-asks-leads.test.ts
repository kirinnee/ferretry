/** Only a lead asks the owner (`plugin_ask`, `config_ask`): a helper is told to ask its lead, and nothing is asked. */
import { describe, expect, test } from 'bun:test';
import { HERON, MINE, refusal, WREN, world } from './ferret-asks-world.ts';

describe('only a lead asks the owner', () => {
  test('a helper is refused a plugin ask and a settings ask with "ask your lead", and nothing is raised', async () => {
    const w = await world({ text: MINE, roles: { [WREN]: 'helper', [HERON]: 'lead' } });
    const plugin = await refusal(async () => await w.wish(['board']));
    expect(plugin).toMatchObject({ status: 403, code: 'lead_only' });
    expect(plugin.message).toContain('ask your lead');
    const setting = await refusal(
      async () => await w.set([{ path: 'limits.yaml', key: ['fleet', 'memoryMax'], value: '40G' }]),
    );
    expect(setting).toMatchObject({ status: 403, code: 'lead_only' });
    expect(w.raised).toHaveLength(0);
    expect(await w.list()).toHaveLength(0);
    w.stop();
  });

  test('a lead asks as before, and so does a ferret nobody can tell the role of', async () => {
    const w = await world({ text: MINE, roles: { [HERON]: 'lead' } });
    expect(await w.wish(['board'], 'on', HERON)).toContain('Asked the owner to turn Board on');
    // WREN has no role in this reader: the ask goes through, as it did before roles were told.
    expect(await w.wish(['agenda'], 'on', WREN)).toContain('Asked the owner to turn Agenda on');
    w.stop();
  });
});
