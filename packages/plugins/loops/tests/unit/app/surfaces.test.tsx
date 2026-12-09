import { describe, expect, test } from 'bun:test';
import { DEFAULT_MACHINE_LOOP_CEILING } from '../../../contract/index.ts';
import { createSurfaces } from '../../../app/views/surfaces.tsx';
import { listAnswer, loopRow, runRow, scriptedClient } from '../../support/app-fixtures.ts';
import { draw } from '../../support/app-harness.tsx';

const SETTINGS = {
  scope: 'machine',
  file: 'absent',
  settings: { ...DEFAULT_MACHINE_LOOP_CEILING },
  defaults: { ...DEFAULT_MACHINE_LOOP_CEILING },
  sentences: [],
};

describe('the six screens and the Settings tab are built once per daemon', () => {
  const { client } = scriptedClient({
    'GET /v1/loops': listAnswer(),
    'GET /v1/loops/:loopId': loopRow(),
    'GET /v1/loops/:loopId/runs': { rows: [runRow()], nextCursor: null },
    'GET /v1/loop-settings/:scope': SETTINGS,
  });
  const surfaces = createSurfaces(client);

  test.each([
    ['loops', {}, 'Review rounds'],
    ['loop', { id: 'L1' }, 'Latest runs'],
    ['loop-runs', { id: 'L1' }, 'Round 1'],
    ['loop-new', {}, 'Pick a template.'],
    ['loop-edit', { id: 'L1' }, 'Edit Review rounds'],
    ['loop-settings', { project: 'machine' }, 'Loop limits'],
  ] as const)('%s', async (id, params, says) => {
    const screen = surfaces.screens[id];
    expect(screen).toBeDefined();
    const page = draw(screen?.({ params }) as never);
    await page.until(says);
  });

  test('a screen with no id in its address asks for nothing in particular, and the project defaults to Unfiled', async () => {
    const page = draw(surfaces.screens['loop-settings']?.({ params: {} }) as never);
    await page.until('Unfiled');
    const bare = draw(surfaces.screens.loop?.({ params: {} }) as never);
    await bare.settle();
    const runs = draw(surfaces.screens['loop-runs']?.({ params: {} }) as never);
    await runs.settle();
    const edit = draw(surfaces.screens['loop-edit']?.({ params: {} }) as never);
    await edit.settle();
  });

  test('the Settings tab is the machine’s loops', async () => {
    const page = draw(surfaces.settings.loops?.({}) as never);
    await page.until('Loops on this machine');
  });
});
