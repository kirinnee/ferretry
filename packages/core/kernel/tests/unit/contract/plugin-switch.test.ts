/** The one reading of "turn a plugin on or off" that `fy plugin on|off` and `POST /v1/plugins/switch` both ask. */
import { describe, expect, test } from 'bun:test';
import {
  buildPluginGraph,
  inEffectSays,
  parsePluginsFile,
  PluginSwitchAnswerSchema,
  PluginSwitchBodySchema,
  planSwitch,
  SIMPLE_MODE_ON_NOTE,
  SimpleModePlanSchema,
  simpleModeOf,
  simpleModePlan,
  switchedPluginsText,
  switchedSimpleText,
  type GraphSubject,
} from '../../../contract/plugin-switch.ts';

const port = (name: string) => ({ [name]: { name } });
const PLUGINS: readonly GraphSubject[] = [
  { id: 'base', provides: port('base') },
  { id: 'mid', provides: port('mid'), needs: port('base') },
  { id: 'top', needs: port('mid'), uses: port('extra') },
  { id: 'extra', provides: port('extra') },
  { id: 'loner', needs: port('missing-provider'), uses: port('loner-self'), provides: port('loner-self') },
];
const graph = buildPluginGraph(PLUGINS);

describe('who needs whom', () => {
  test("edges are the providers a plugin's tokens resolve to, never itself and never an unprovided port", () => {
    expect(graph.edges('top')).toEqual({ needs: ['mid'], uses: ['extra'] });
    expect(graph.edges('loner')).toEqual({ needs: [], uses: [] });
    expect(graph.edges('ghost')).toEqual({ needs: [], uses: [] });
  });
  test('dependents are transitive and sorted; users only use', () => {
    expect(graph.dependentsOf('base')).toEqual(['mid', 'top']);
    expect(graph.dependentsOf('top')).toEqual([]);
    expect(graph.usersOf('extra')).toEqual(['top']);
  });
});

const subject = (id: string, core = false) => ({ id, title: id.toUpperCase(), core });
const running = (on: Record<string, boolean>) => (id: string) => on[id];

describe('planSwitch', () => {
  test('a core piece is refused whichever way', () => {
    const plan = planSwitch({
      subject: subject('gate', true),
      to: 'off',
      graph,
      running: running({}),
      withDependents: true,
      withNeeds: true,
    });
    expect(plan).toEqual({ kind: 'refused', refusal: { kind: 'core', title: 'GATE' } });
  });
  test('a work plugin is switched alone: turning it on says only it, never the other two', () => {
    const base = { graph, running: running({}), withDependents: false, withNeeds: false } as const;
    expect(planSwitch({ ...base, subject: subject('topics'), to: 'on' })).toEqual({
      kind: 'ok',
      ids: ['topics'],
      shown: ['topics'],
    });
    expect(planSwitch({ ...base, subject: subject('topics'), to: 'off' })).toEqual({
      kind: 'ok',
      ids: ['topics'],
      shown: ['topics'],
    });
  });
  test('off: what is running and needs it is named first; confirmed, it goes along; stopped ones are not named', () => {
    const base = {
      subject: subject('base'),
      to: 'off',
      graph,
      running: running({ mid: true, top: false }),
      withNeeds: false,
    } as const;
    expect(planSwitch({ ...base, withDependents: false })).toEqual({
      kind: 'refused',
      refusal: { kind: 'needed-by', title: 'BASE', ids: ['mid'] },
    });
    expect(planSwitch({ ...base, withDependents: true })).toEqual({
      kind: 'ok',
      ids: ['base', 'mid'],
      shown: ['base', 'mid'],
    });
    expect(planSwitch({ ...base, running: running({}), withDependents: false })).toMatchObject({
      kind: 'ok',
      ids: ['base'],
    });
  });
  test('on: what it needs that is off is named first; confirmed, it comes on too; running ones are left alone', () => {
    const base = {
      subject: subject('mid'),
      to: 'on',
      graph,
      running: running({ base: false }),
      withDependents: false,
    } as const;
    expect(planSwitch({ ...base, withNeeds: false })).toEqual({
      kind: 'refused',
      refusal: { kind: 'needs-off', title: 'MID', ids: ['base'] },
    });
    expect(planSwitch({ ...base, withNeeds: true })).toMatchObject({ kind: 'ok', ids: ['mid', 'base'] });
    expect(planSwitch({ ...base, running: running({ base: true }), withNeeds: false })).toMatchObject({
      kind: 'ok',
      ids: ['mid'],
    });
  });
  test('an unreadable file, or one that is not a map of on/off, is "unreadable"', () => {
    expect(switchedPluginsText('plugins: [oops\n', ['a'], 'off')).toEqual({ kind: 'unreadable' });
    expect(switchedPluginsText('plugins:\n  a: maybe\n', ['a'], 'off')).toEqual({ kind: 'unreadable' });
    expect(parsePluginsFile('{')).toBeUndefined();
  });
  test('off writes the line, keeping what the person wrote; on removes nothing but turns an off line on', () => {
    const off = switchedPluginsText('# mine\nplugins:\n  b: on # keep\n', ['a'], 'off');
    expect(off).toMatchObject({ kind: 'text' });
    expect(off.kind === 'text' ? off.text : '').toContain('# mine');
    expect(off.kind === 'text' ? off.text : '').toContain('a: off');
    const on = switchedPluginsText('plugins:\n  a: off\n', ['a'], 'on');
    expect(on.kind === 'text' ? on.text : '').toContain('a: on');
  });
  test('nothing to change is "same", an empty or missing file included', () => {
    expect(switchedPluginsText('plugins:\n  a: off\n', ['a'], 'off')).toEqual({ kind: 'same' });
    expect(switchedPluginsText('', ['a'], 'on')).toEqual({ kind: 'same' });
    expect(switchedPluginsText('', ['a'], 'off')).toMatchObject({ kind: 'text' });
  });
  test('work plugins: on turns work on; off keeps a work that is not on as it is, and writes the line once work is on', () => {
    const on = switchedPluginsText('', ['board', 'agenda'], 'on');
    expect(on.kind === 'text' ? on.text : '').toContain('work: on');
    expect(switchedPluginsText('', ['board'], 'off')).toEqual({ kind: 'same' });
    const off = switchedPluginsText('work: on\n', ['board'], 'off');
    expect(off.kind === 'text' ? off.text : '').toContain('board: off');
  });
});

describe('three independent work plugins on one work line', () => {
  const on = (existing: string, id: string): Record<string, unknown> => {
    const edit = switchedPluginsText(existing, [id], 'on');
    return edit.kind === 'text'
      ? ((parsePluginsFile(edit.text) as Record<string, unknown> | undefined) ?? {})
      : { same: true };
  };
  test.each(['board', 'agenda', 'topics'])(
    'from an empty file, turning %s on writes work: on and an off line for the other two',
    id => {
      const file = on('', id) as { work?: string; plugins: Record<string, string> };
      expect(file.work).toBe('on');
      const others = ['board', 'agenda', 'topics'].filter(other => other !== id);
      expect(others.map(other => file.plugins[other])).toEqual(['off', 'off']);
      expect(file.plugins[id]).toBeUndefined();
    },
  );
  test('with work on and one plugin off by its own line, turning that one on only turns its line to on; the others are not touched', () => {
    const file = on('work: on\nplugins:\n  agenda: off # mine\n  topics: off\n', 'agenda') as {
      work?: string;
      plugins: Record<string, string>;
    };
    expect(file).toMatchObject({ work: 'on', plugins: { agenda: 'on', topics: 'off' } });
    const edit = switchedPluginsText('work: on\nplugins:\n  agenda: off # mine\n', ['agenda'], 'on');
    expect(edit.kind === 'text' ? edit.text : '').toContain('# mine');
  });
  test('with work on and no line, turning one on is the same: the others are already on', () => {
    expect(switchedPluginsText('work: on\n', ['board'], 'on')).toEqual({ kind: 'same' });
  });
  test('turning a second one on later turns its off line to on, and the first stays on', () => {
    const first = switchedPluginsText('', ['board'], 'on');
    const text = first.kind === 'text' ? first.text : '';
    const file = on(text, 'topics') as { work?: string; plugins: Record<string, string> };
    expect(file).toMatchObject({ work: 'on', plugins: { agenda: 'off', topics: 'on' } });
    expect(file.plugins.board).toBeUndefined();
  });
  test('an off line a person left with work off is kept as off when the other one comes on', () => {
    const file = on('plugins:\n  board: on\n', 'agenda') as { work?: string; plugins: Record<string, string> };
    expect(file).toMatchObject({ work: 'on', plugins: { board: 'off', topics: 'off' } });
  });
});

describe('simple mode is one key', () => {
  test('simpleModeOf reads it: on only when it says on, nothing when the file cannot be read', () => {
    expect(simpleModeOf('simple: on\n')).toBe(true);
    expect(simpleModeOf('simple: off\n')).toBe(false);
    expect(simpleModeOf('')).toBe(false);
    expect(simpleModeOf('plugins: [unclosed\n')).toBeUndefined();
  });
  test('turning it on edits only that key and keeps comments; turning it off from nothing changes nothing', () => {
    const on = switchedSimpleText('# mine\nplugins:\n  voice: off # keep\n', 'on');
    expect(on.kind === 'text' ? on.text : '').toContain('# mine');
    expect(on.kind === 'text' ? on.text : '').toContain('voice: off # keep');
    expect(on.kind === 'text' ? on.text : '').toContain('simple: on');
    expect(switchedSimpleText('simple: on\n', 'on')).toEqual({ kind: 'same' });
    expect(switchedSimpleText('plugins: {}\n', 'off')).toEqual({ kind: 'same' });
    const off = switchedSimpleText('simple: on\n', 'off');
    expect(off.kind === 'text' ? off.text : '').toContain('simple: off');
    expect(switchedSimpleText('plugins: [unclosed\n', 'on')).toEqual({ kind: 'unreadable' });
  });
  test('a plugin switch leaves the simple key alone', () => {
    const edit = switchedPluginsText('simple: on\n', ['a'], 'off');
    expect(edit.kind === 'text' ? edit.text : '').toContain('simple: on');
  });
});

describe('what the version in effect already says', () => {
  test('is true only when every id already has the state asked for', () => {
    const written = { plugins: { top: 'off', mid: 'off' } };
    expect(inEffectSays(written, ['top'], 'off')).toBe(true);
    expect(inEffectSays(written, ['top', 'mid'], 'off')).toBe(true);
    expect(inEffectSays(written, ['top'], 'on')).toBe(false);
    expect(inEffectSays(written, ['top', 'extra'], 'off')).toBe(false);
  });
  test('says Work on only when work is on, and nothing for what is not a plugins file', () => {
    expect(inEffectSays({ work: 'on' }, ['board'], 'on')).toBe(true);
    expect(inEffectSays({ work: 'off' }, ['board'], 'on')).toBe(false);
    expect(inEffectSays(undefined, ['top'], 'on')).toBe(true);
    expect(inEffectSays(undefined, ['top'], 'off')).toBe(false);
    expect(inEffectSays('nonsense', ['top'], 'off')).toBe(false);
  });
});

describe('a plugin that starts off', () => {
  const startsOff = (id: string): boolean => id === 'quiet';
  test('turning it on writes its line, and only its line', () => {
    expect(switchedPluginsText('# mine\nplugins:\n  a: off\n', ['quiet', 'b'], 'on', startsOff)).toEqual({
      kind: 'text',
      text: '# mine\nplugins:\n  a: off\n  quiet: on\n',
    });
    expect(switchedPluginsText('plugins:\n  quiet: off\n', ['quiet'], 'on', startsOff)).toEqual({
      kind: 'text',
      text: 'plugins:\n  quiet: on\n',
    });
    expect(switchedPluginsText('plugins:\n  quiet: on\n', ['quiet'], 'on', startsOff)).toEqual({ kind: 'same' });
  });
  test('a file with no line for it does not say it is on', () => {
    expect(inEffectSays({}, ['quiet'], 'on', startsOff)).toBe(false);
    expect(inEffectSays({ plugins: { quiet: 'on' } }, ['quiet'], 'on', startsOff)).toBe(true);
  });
});

describe('the wire', () => {
  test('the body is strict and the answer round-trips', () => {
    expect(PluginSwitchBodySchema.safeParse({ id: 'streaming', to: 'off', withDependents: true }).success).toBe(true);
    expect(PluginSwitchBodySchema.safeParse({ id: 'streaming', to: 'off', extra: 1 }).success).toBe(false);
    const answer = {
      outcome: 'applied' as const,
      to: 'off' as const,
      ids: ['streaming'],
      shown: ['streaming'],
      restartNeeded: true,
      etag: 'e',
    };
    expect(PluginSwitchAnswerSchema.parse(answer)).toEqual(answer);
    expect(PluginSwitchAnswerSchema.safeParse({ ...answer, outcome: 'done' }).success).toBe(false);
  });
});

describe('what simple mode does', () => {
  test('the plugins that are running and not core or chat set go off; core and the chat set stay, running or not', () => {
    const plan = simpleModePlan([
      { id: 'gate', title: 'Gate', core: true, on: true },
      { id: 'chat', title: 'Chat', chatSet: true, on: false },
      { id: 'voice', title: 'Voice', on: true },
      { id: 'board', title: 'Board', on: false },
    ]);
    expect(plan.goesOff).toEqual([{ id: 'voice', title: 'Voice' }]);
    expect(plan.stays).toEqual([
      { id: 'gate', title: 'Gate' },
      { id: 'chat', title: 'Chat' },
    ]);
    expect(SimpleModePlanSchema.safeParse(plan).success).toBe(true);
    expect(SIMPLE_MODE_ON_NOTE).toBe('simple mode is on — this has no effect until you turn it off');
  });
});
