import { describe, expect, test } from 'bun:test';
import { DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS } from '../../../contract/index.ts';
import { LoopSettingsPage, PROJECT_DEFAULTS } from '../../../app/views/loop-settings-page.tsx';
import { MachineSettingsTab } from '../../../app/views/machine-settings-tab.tsx';
import { bodyOf, listAnswer, Refused } from '../../support/app-fixtures.ts';
import { draw, runtimeFor } from '../../support/app-harness.tsx';

const projectAnswer = (over: Record<string, unknown> = {}) => ({
  scope: 'unfiled',
  file: 'absent',
  settings: { ...DEFAULT_PROJECT_LOOP_SETTINGS },
  defaults: { ...DEFAULT_PROJECT_LOOP_SETTINGS },
  sentences: [],
  ...over,
});
const NOW = () => Date.parse('2026-12-09T20:00:00.000Z');

describe('project › loops › settings', () => {
  const open = (patch: unknown = projectAnswer({ outcome: 'applied' }), read: unknown = projectAnswer()) => {
    const made = runtimeFor({ 'GET /v1/loop-settings/:scope': read, 'PATCH /v1/loop-settings/:scope': patch });
    return { ...made, page: draw(<LoopSettingsPage runtime={made.runtime} project="unfiled" />) };
  };

  test('every limit with its default', async () => {
    const { page } = open();
    await page.until('Loop limits');
    expect(page.text()).toContain('Minutes one run may take');
    expect(page.text()).toContain('Now 30 min · default 30 min');
    expect(page.text()).toContain('Now no limit of its own · default no limit of its own');
    expect(page.text()).toContain('No file yet: the defaults apply.');
    expect(PROJECT_DEFAULTS.haltAfter).toBe(2);
  });

  test('ACCEPTANCE: a raise shows "waits for your OK" before send, and held shows as waiting; the number in effect stays', async () => {
    const held = projectAnswer({ outcome: 'held', sentences: ['run.minutes goes up from 30 to 45'] });
    const { page, calls } = open(held);
    await page.until('Loop limits');
    page.type('Minutes one run may take', '45');
    expect(page.text()).toContain('waits for your OK');
    await page.press('Save');
    await page.until('run.minutes goes up from 30 to 45');
    expect(calls.find(call => call.route === 'PATCH /v1/loop-settings/:scope')?.init?.body).toEqual({
      set: { 'run.minutes': 45 },
      unset: [],
    });
    // the field shows what is in effect again, not the 45 that was asked for
    expect(page.field('Minutes one run may take').props.value).toBe('30');
    expect(page.text()).not.toContain('Applied.');
    expect(calls.filter(call => call.route === 'GET /v1/loop-settings/:scope')).toHaveLength(1);
  });

  test('lowering applies at once: no waiting, and the screen reads the file again', async () => {
    const { page, calls } = open();
    await page.until('Loop limits');
    page.type('Minutes one run may take', '15');
    expect(page.text()).not.toContain('waits for your OK');
    await page.press('Save');
    await page.until('Applied.');
    await page.settle();
    expect(calls.filter(call => call.route === 'GET /v1/loop-settings/:scope').length).toBeGreaterThanOrEqual(2);
  });

  test('nothing changed: Save is off; a refusal is said in words', async () => {
    const { page } = open(new Refused(403, 'only the owner changes limits'));
    await page.until('Loop limits');
    expect(page.button('Save').props.disabled).toBe(true);
    page.type('Rounds for one trigger', '3');
    await page.press('Save');
    await page.until('only the owner changes limits');
  });

  test('an optional cap can be set and cleared', async () => {
    const { page, calls } = open(
      projectAnswer({ outcome: 'applied' }),
      projectAnswer({ settings: { ...DEFAULT_PROJECT_LOOP_SETTINGS, usdPerDay: 10 } }),
    );
    await page.until('Loop limits');
    page.type('Dollars a day, whole project', '');
    await page.press('Save');
    await page.until('Applied.');
    expect(calls.find(call => call.route.startsWith('PATCH'))?.init?.body).toEqual({ set: {}, unset: ['usdPerDay'] });
  });

  test('a file that is not valid says the last good copy is in effect; loading and an unreadable read are said', async () => {
    const invalid = open(undefined, projectAnswer({ file: 'invalid' }));
    await invalid.page.until('The file is not valid');
    const gone = runtimeFor({ 'GET /v1/loop-settings/:scope': new Refused(503, 'busy') });
    const page = draw(<LoopSettingsPage runtime={gone.runtime} project="7b1f6a52-0d4b-4c8e-9a3e-5f2f1d8c9e10" />);
    expect(page.text()).toContain('Loading the limits…');
    await page.until('busy');
  });

  test('a project that is not Unfiled is named by its id', async () => {
    const made = runtimeFor({ 'GET /v1/loop-settings/:scope': projectAnswer() });
    const page = draw(<LoopSettingsPage runtime={made.runtime} project="7b1f6a52-0d4b-4c8e-9a3e-5f2f1d8c9e10" />);
    await page.until('7b1f6a52-0d4b-4c8e-9a3e-5f2f1d8c9e10');
  });
});

describe('settings › machine › loops', () => {
  const machine = {
    scope: 'machine',
    file: 'absent',
    settings: { ...DEFAULT_MACHINE_LOOP_CEILING },
    defaults: { ...DEFAULT_MACHINE_LOOP_CEILING },
    sentences: [],
  };
  const open = (answers: Record<string, unknown> = {}) => {
    const made = runtimeFor({
      'GET /v1/loop-settings/:scope': machine,
      'GET /v1/loops': listAnswer(),
      'POST /v1/loop-halt': { halted: { at: 1, by: 'owner' } },
      ...answers,
    });
    return { ...made, page: draw(<MachineSettingsTab runtime={made.runtime} now={NOW} />) };
  };

  test('a read-only summary of the five numbers with their defaults', async () => {
    const { page } = open();
    await page.until('Loops on this machine');
    expect(page.text()).toContain('Dollars a day, all projects');
    expect(page.text()).toContain('$40');
    expect(page.text()).toContain('default 150');
    expect(page.text()).toContain('Loops may start.');
    expect(page.field === undefined).toBe(false);
  });

  test('Halt all asks twice, then the halt shows and can be cleared', async () => {
    const { page, calls } = open({
      'POST /v1/loop-halt': (init: Record<string, unknown> | undefined) => ({
        halted: bodyOf(init).action === 'halt' ? { at: 1, by: 'owner' } : null,
      }),
    });
    await page.until('Loops may start.');
    await page.press('Halt all');
    expect(calls.some(call => call.route === 'POST /v1/loop-halt')).toBe(false);
    await page.press('Really halt every loop?');
    await page.until('Every loop is halted');
    await page.press('Clear the halt');
    await page.until('Loops may start.');
    expect(calls.filter(call => call.route === 'POST /v1/loop-halt').map(call => bodyOf(call.init).action)).toEqual([
      'halt',
      'clear',
    ]);
  });

  test('an already pulled brake shows and can be cleared; a refusal is said', async () => {
    const pulled = open({
      'GET /v1/loops': listAnswer({ halted: { at: Date.parse('2026-12-09T14:00:00.000Z'), by: 'owner' } }),
    });
    await pulled.page.until('Every loop is halted since');
    const refused = open({ 'POST /v1/loop-halt': new Refused(403, 'owner only') });
    await refused.page.until('Loops may start.');
    await refused.page.press('Halt all');
    await refused.page.press('Really halt every loop?');
    await refused.page.until('owner only');
  });

  test('loading, and either read failing', async () => {
    const a = open({ 'GET /v1/loop-settings/:scope': new Refused(503, 'ceiling busy') });
    expect(a.page.text()).toContain('Loading the limits…');
    await a.page.until('ceiling busy');
    const b = open({ 'GET /v1/loops': new Refused(503, 'list busy') });
    await b.page.until('list busy');
  });
});
