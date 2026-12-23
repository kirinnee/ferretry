import { beforeEach, describe, expect, it } from 'bun:test';
import { abovePack, PACK_NOW, TOBI, usageOffPack } from '../../support/pack-fixtures.ts';
import { mockUi, testClock } from '../../support/ui-doubles.tsx';
import { steeredClock } from '../../support/timers.ts';

mockUi();
const { ancestorsOf, figuresOf, membersOf } = await import('../../../../app/lib/pack-model.ts');

beforeEach(() => {
  testClock.impl = steeredClock(PACK_NOW);
});

describe('the ferrets above the asked one', () => {
  const table = abovePack();
  const members = membersOf(table);

  it('does not count them in the pack: members stay the asked ferret and what is below it', () => {
    expect(members.map(member => member.id)).toEqual(['f-mara', 'f-tobi', 'f-ines', 'f-wren', 'f-odo']);
  });
});

describe('what a card says of a ferret’s work', () => {
  it('writes turns, tokens in and out, the cache share and the context in plain words', () => {
    const figures = figuresOf(TOBI);
    expect(figures.turns).toBe('9 turns');
    expect(figures.tokens).toBe('8.05M in · 75.0k out');
    expect(figures.cached).toBe('91% of input from cache');
    expect(figures.context).toBe('context 84% now');
    expect(figures.why).toBeUndefined();
  });
  it('says "not measured" and why, never a zero', () => {
    const figures = figuresOf(usageOffPack().rows[0] as typeof TOBI);
    expect(figures.turns).toBe('turns not measured');
    expect(figures.tokens).toBe('tokens not measured');
    expect(figures.why).toContain('Usage is off');
  });
  it('says the figures are not shown to this device when the caller may not read them', () => {
    const bea = ancestorsOf(abovePack())[1] as ReturnType<typeof ancestorsOf>[number];
    expect(figuresOf(bea).why).toBe('Not shown to this device.');
    expect(figuresOf(bea).turns).toBe('turns not shown');
    expect(figuresOf(bea).tokens).toBe('tokens not shown');
    expect(figuresOf(bea).context).toBe('context not shown');
  });
  it('marks every figure of a partly read session as a floor', () => {
    const partial = {
      ...TOBI,
      spend: { ...(TOBI.spend as NonNullable<typeof TOBI.spend>), partial: 'still being read' },
    };
    expect(figuresOf(partial).turns).toBe('≥9 turns');
    expect(figuresOf(partial).tokens.startsWith('≥')).toBe(true);
  });
});
