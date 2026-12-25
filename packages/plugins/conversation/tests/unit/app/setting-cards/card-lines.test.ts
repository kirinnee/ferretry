/**
 * What a setting card says is worked out from the checked words, what the device holds, and what was pressed before:
 * never from what a command printed, and never a second step after a press.
 */
import { describe, expect, test } from 'bun:test';
import { askedSettings, keepLines, lineOf, movedBy, putBack } from '../../../../app/setting-cards/card-lines.ts';
import type { KeptChange } from '../../../../app/setting-cards/kept-changes.ts';
import { held, MODE, ran, SPEED, VOICE } from './card-kit.ts';

const FERRET = 'ferret-1';
const asking = (words: string, ...settings: readonly ReturnType<typeof held>[]) =>
  askedSettings(
    [ran(words)],
    settings.map(each => each.here),
    FERRET,
  );

describe('askedSettings', () => {
  const speed = held(SPEED, '1.1');
  const mode = held(MODE, 'light');
  const here = [speed.here, mode.here];
  const names = (...commands: Parameters<typeof askedSettings>[0]) =>
    askedSettings(commands, here, FERRET).map(each => each.here.decl.name);

  test('joins the commands of one row; the last word on a setting wins', () => {
    const asked = askedSettings(
      [ran('voice.speed slower'), ran('look.mode=dark voice.speed=1.5', { key: 'call-1#1' })],
      here,
      FERRET,
    );
    expect(asked.map(each => [each.here.decl.name, each.card, each.change])).toEqual([
      ['voice.speed', 'ferret-1/call-1#1', { kind: 'value', value: '1.5' }],
      ['look.mode', 'ferret-1/call-1#1', { kind: 'value', value: 'dark' }],
    ]);
  });

  test('a command that is refused, still running, or asks for a value the list does not know asks for nothing', () => {
    expect(names(ran('voice.speed slower', { state: 'failed' }))).toEqual([]);
    expect(names(ran('voice.speed slower', { state: 'running' }))).toEqual([]);
    expect(names(ran('voice.speed 9'))).toEqual([]);
    expect(names(ran('voice.volume louder'))).toEqual([]);
    expect(names(ran('look.mode=dark voice.speed=9'))).toEqual([]);
    expect(names({ ...ran('x'), words: ['show', 'sign-in'] })).toEqual([]);
  });

  test('a request keeps its name in a copy of the chat, where another ferret holds the same call', () => {
    const ts = '2026-12-23T23:00:00.000Z';
    const cards = ['ferret-1', 'ferret-2'].map(
      ferret => askedSettings([ran('voice.speed slower', { ts })], here, ferret)[0]?.card,
    );
    expect(cards).toEqual([`call-1#0@${ts}`, `call-1#0@${ts}`]);
  });

  test('a script that failed elsewhere still ran this command', () => {
    expect(names(ran('look.mode dark', { alone: false, state: 'failed' }))).toEqual(['look.mode']);
  });
});

describe('lineOf', () => {
  const line = (words: string, setting: ReturnType<typeof held>, record?: KeptChange, picked?: string) => {
    const [asked] = asking(words, setting);
    if (asked === undefined) throw new Error('nothing was asked');
    return lineOf(asked, record, picked).state;
  };
  const record = (more: Partial<KeptChange> = {}): KeptChange => ({
    card: 'ferret-1/call-1#0',
    name: 'voice.speed',
    old: '1.1',
    value: '1.0',
    at: 1,
    ...more,
  });

  test('a step counts from what THIS device holds', () => {
    expect(line('voice.speed slower', held(SPEED, '1.4'))).toEqual({ kind: 'offer', now: '1.4', target: '1.3' });
    expect(line('voice.speed --by -0.5', held(SPEED, '1.0'))).toEqual({ kind: 'offer', now: '1.0', target: '0.8' });
  });

  test('nothing is offered that is already so', () => {
    expect(line('voice.speed slower', held(SPEED, '0.8'))).toMatchObject({ kind: 'already', end: true });
    expect(line('look.mode dark', held(MODE, 'dark'))).toMatchObject({ kind: 'already', end: false });
  });

  test('a step that was pressed is not offered again, not after a reload and not after Undo', () => {
    expect(line('voice.speed slower', held(SPEED, '1.0'), record())).toMatchObject({ kind: 'kept', now: '1.0' });
    expect(line('voice.speed slower', held(SPEED, '1.1'), record({ undone: true }))).toEqual({
      kind: 'offer',
      now: '1.1',
      target: '1.0',
    });
  });

  test('a value changed again since has nothing to undo', () => {
    expect(line('voice.speed slower', held(SPEED, '1.7'), record())).toEqual({ kind: 'changed', now: '1.7' });
  });

  test('the person’s own − and + go before the ferret’s guess', () => {
    expect(line('voice.speed slower', held(SPEED, '1.1'), undefined, '0.9')).toMatchObject({ target: '0.9' });
  });

  test('a name is looked up on this device, and a plugin that is off is said', () => {
    const voice = held(VOICE, 'best', { resolve: name => (name === 'Anna' ? 'uri:anna' : undefined) });
    expect(line('voice.voice Anna', voice)).toEqual({ kind: 'offer', now: 'best', target: 'uri:anna' });
    expect(line('voice.voice Nobody', voice)).toEqual({ kind: 'unknown' });
    const { binding: _off, ...off } = held(SPEED, '1.1').here;
    expect(line('voice.speed slower', { ...held(SPEED, '1.1'), here: off })).toEqual({ kind: 'off' });
  });
});

describe('pressing and putting back', () => {
  const linesOf = (words: string, ...settings: readonly ReturnType<typeof held>[]) =>
    asking(words, ...settings).map(asked => lineOf(asked, undefined, undefined));

  test('writes the offered value and remembers the old one; putting back restores it', () => {
    const speed = held(SPEED, '1.1');
    const lines = linesOf('voice.speed slower', speed);
    const [change] = keepLines(lines, 7);
    expect(speed.value).toBe('1.0');
    expect(change).toEqual({ card: 'ferret-1/call-1#0', name: 'voice.speed', old: '1.1', value: '1.0', at: 7 });
    putBack(speed.here, change as KeptChange);
    expect(speed.value).toBe('1.1');
  });

  test('a setting whose state is more than its value is put back by its own mark', () => {
    const restored: string[] = [];
    const mode = held(MODE, 'light', { mark: () => 'absent', restore: mark => void restored.push(mark) });
    const [change] = keepLines(linesOf('look.mode dark', mode), 7);
    putBack(mode.here, change as KeptChange);
    expect(restored).toEqual(['absent']);
  });

  test('all or none: a line that fails puts back the ones before it, and says so', () => {
    const mode = held(MODE, 'light');
    const speed = held(SPEED, '1.1', {
      write: () => {
        throw new Error('the browser is full');
      },
    });
    expect(() => keepLines(linesOf('look.mode=dark voice.speed=1.5', mode, speed), 7)).toThrow(
      'Nothing was changed. Reading speed: the browser is full.',
    );
    expect([mode.value, speed.value]).toEqual(['light', '1.1']);
  });

  test('a line that could not be put back is named, never called unchanged', () => {
    let writes = 0;
    const mode: ReturnType<typeof held> = held(MODE, 'light', {
      write: value => {
        writes += 1;
        if (writes > 1) throw new Error('the browser is full');
        mode.change(value);
      },
    });
    const speed = held(SPEED, '1.1', { write: () => undefined });
    expect(() => keepLines(linesOf('look.mode=dark voice.speed=1.5', mode, speed), 7)).toThrow(
      'Look at Colour mode in Settings: it could not be put back.',
    );
  });

  test('a device that takes the write and keeps its old value is said, not shown as done', () => {
    const mode = held(MODE, 'light');
    const speed = held(SPEED, '1.1', { write: () => undefined });
    expect(() => keepLines(linesOf('look.mode=dark voice.speed=1.5', mode, speed), 7)).toThrow('did not take it');
    expect(mode.value).toBe('light');
  });

  test('− and + move by one step, and a setting without an order has none', () => {
    expect(movedBy(held(SPEED, '1.1').here, '1.0', 1)).toBe('1.1');
    expect(movedBy(held(MODE, 'dark').here, 'dark', 1)).toBeUndefined();
  });
});
