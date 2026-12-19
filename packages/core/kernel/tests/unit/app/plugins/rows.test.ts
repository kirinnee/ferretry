import { describe, expect, it } from 'bun:test';
import { PLUGIN_PURPOSES, purposeOf } from '../../../../app/plugins/lib/purposes.ts';
import { confirmAnswer, confirmBody, confirmQuestion } from '../../../../app/plugins/lib/switch.ts';
import { buildRows, type CompiledPlugin, neededByWords, runningOf } from '../../../../app/plugins/lib/rows.ts';

const token = (name: string) => ({ name });
const plugin = (
  id: string,
  title: string,
  extra: { core?: boolean; needs?: string[]; provides?: string[] } = {},
): CompiledPlugin => ({
  id,
  title,
  core: extra.core ?? false,
  manifest: {
    id,
    provides: Object.fromEntries((extra.provides ?? []).map(name => [name, token(name)])),
    needs: Object.fromEntries((extra.needs ?? []).map(name => [name, token(name)])),
  },
});

describe('what the machine runs now', () => {
  it('reads an inventory by id, and says nothing for any other body', () => {
    const read = runningOf({
      protocol: 1,
      plugins: [
        { id: 'a', on: true, contract: 'x' },
        { id: 'b', on: false },
      ],
    });
    expect(read?.get('a')).toBe(true);
    expect(read?.get('b')).toBe(false);
    expect(runningOf({ nope: 1 })).toBeUndefined();
    expect(runningOf(null)).toBeUndefined();
  });
});

describe('purposes', () => {
  it('has a plain one-line sentence for each known plugin and none for a stranger', () => {
    expect(purposeOf('updates')).toBe(PLUGIN_PURPOSES.updates ?? '');
    expect(purposeOf('nobody-knows')).toBeUndefined();
    for (const [id, line] of Object.entries(PLUGIN_PURPOSES)) {
      expect(line.length, id).toBeGreaterThan(8);
      expect(line.endsWith('.'), id).toBe(true);
      expect(line.length, id).toBeLessThan(90);
    }
  });
});

describe('one set of names', () => {
  it('has the list, the question, the body and the button say the same titles', () => {
    const compiled = [
      plugin('voice', 'Voice', { provides: ['speech'] }),
      plugin('speaker', 'Speaker', { needs: ['speech'] }),
    ];
    const rows = buildRows(
      compiled,
      new Map([
        ['voice', true],
        ['speaker', true],
      ]),
    );
    const titleOf = (id: string): string => rows.find(row => row.id === id)?.title ?? id;
    const voice = rows.find(row => row.id === 'voice');
    // The machine's 409 for "turn Voice off" names the plugins it takes along, by id.
    const confirm = { plugin: 'voice', to: 'off' as const, sentence: 'other names', ids: ['speaker'] };
    expect(neededByWords(voice as never)).toBe('Needed by: Speaker');
    expect(confirmQuestion(confirm, titleOf)).toBe('Turn off Voice and Speaker?');
    expect(confirmBody(confirm, titleOf)).toBe('Voice is needed by Speaker. Turning it off turns Speaker off too.');
    expect(confirmAnswer(confirm, titleOf)).toBe('Turn off Voice and Speaker');
  });
});

describe('the rows', () => {
  const compiled = [
    plugin('voice', 'Voice', { provides: ['speech'] }),
    plugin('speaker', 'Speaker', { needs: ['speech'] }),
    plugin('assistant', 'Assistant', { needs: ['speech'] }),
    plugin('kernel', 'Kernel', { core: true }),
  ];

  it('joins the machine, the app and who needs whom, sorted by title', () => {
    const rows = buildRows(
      compiled,
      new Map([
        ['voice', true],
        ['speaker', false],
        ['kernel', true],
      ]),
    );
    expect(rows.map(row => row.id)).toEqual(['assistant', 'kernel', 'speaker', 'voice']);
    const voice = rows.find(row => row.id === 'voice');
    // Speaker is off, so turning Voice off stops nothing of it: it is not named.
    expect(voice).toMatchObject({ title: 'Voice', core: false, on: true, neededBy: ['Assistant'] });
    expect(voice?.purpose).toBe(purposeOf('voice'));
    expect(rows.find(row => row.id === 'assistant')?.on).toBeUndefined();
    expect(rows.find(row => row.id === 'kernel')?.core).toBe(true);
  });

  it('says who needs a plugin, or nothing', () => {
    const rows = buildRows(compiled, undefined);
    expect(neededByWords(rows.find(row => row.id === 'voice') as never)).toBe('Needed by: Assistant, Speaker');
    expect(neededByWords(rows.find(row => row.id === 'speaker') as never)).toBeUndefined();
  });

  it('names what turning a plugin off stops: running dependents, through another plugin too, never an off one', () => {
    const chain = [
      plugin('base', 'Base', { provides: ['base'] }),
      plugin('mid', 'Mid', { provides: ['mid'], needs: ['base'] }),
      plugin('top', 'Top', { needs: ['mid'] }),
      plugin('side', 'Side', { needs: ['base'] }),
    ];
    const on = (ids: string[]) => new Map(ids.map(id => [id, true] as const));
    const all = buildRows(chain, on(['base', 'mid', 'top', 'side']));
    expect(all.find(row => row.id === 'base')?.neededBy).toEqual(['Mid', 'Side', 'Top']);
    const topOff = buildRows(chain, new Map([...on(['base', 'mid', 'side']), ['top', false]]));
    expect(topOff.find(row => row.id === 'base')?.neededBy).toEqual(['Mid', 'Side']);
    expect(topOff.find(row => row.id === 'mid')?.neededBy).toEqual([]);
  });

  it('keeps a plugin only the machine knows, by its id, never as core', () => {
    const rows = buildRows(compiled, new Map([['mystery', true]]));
    expect(rows.find(row => row.id === 'mystery')).toEqual({
      id: 'mystery',
      title: 'mystery',
      purpose: undefined,
      core: false,
      on: true,
      neededBy: [],
    });
  });
});
