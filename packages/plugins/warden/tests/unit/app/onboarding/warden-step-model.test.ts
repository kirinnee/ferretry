import { describe, expect, it } from 'bun:test';
import {
  choiceLine,
  dollars,
  choiceOf,
  choiceSpends,
  heldLine,
  parseDailyLimit,
  patchFor,
  suggestSmallModel,
  WARDEN_CHOICES,
  wardenFileExists,
} from '../../../../app/features/onboarding/warden-step-model.ts';
import { wardenConfig } from '../../../support/app/warden.ts';

describe('the Warden step answers', () => {
  it('offers the three cards in the order they cost, each saying what it is for', () => {
    expect(WARDEN_CHOICES.map(choice => choice.title)).toEqual(['Rules only', '+ Jev', '+ LLM investigation']);
    expect(choiceLine(WARDEN_CHOICES[0]!)).toContain('stands still');
    expect(choiceLine(WARDEN_CHOICES[1]!)).toContain('Jev tells a stuck ferret from a slow one');
    expect(choiceLine(WARDEN_CHOICES[2]!)).toContain('finds out why and gets it going');
  });

  it('says each card as ONE sentence and its price, the prices being the code’s own daily limits', () => {
    expect(WARDEN_CHOICES.map(copy => choiceLine(copy))).toEqual([
      'Rules see that a ferret stands still. Free.',
      'Jev tells a stuck ferret from a slow one. Up to $0.50 a day.',
      'The LLM Warden finds out why and gets it going. Up to $2 a day.',
    ]);
    // The same numbers as the settings the machine ships with, never a number written beside the card.
    expect(wardenConfig().caps.jevUsdPerDay).toBe(0.5);
    expect(wardenConfig().caps.investigationUsdPerDay).toBe(2);
  });

  it('names the machine’s own limits when they are not the defaults', () => {
    const caps = { jevUsdPerDay: 1.25, investigationUsdPerDay: 10 };
    expect(choiceLine(WARDEN_CHOICES[1]!, caps)).toContain('Up to $1.25 a day.');
    expect(choiceLine(WARDEN_CHOICES[2]!, caps)).toContain('Up to $10 a day.');
    expect(dollars(0.5)).toBe('$0.50');
    expect(dollars(2)).toBe('$2');
  });

  it('marks exactly the full card as Recommended, and no card costs money until it is picked', () => {
    expect(WARDEN_CHOICES.filter(choice => choice.recommended === true).map(choice => choice.id)).toEqual(['llm']);
    expect(choiceSpends('rules')).toBe(false);
    expect(choiceSpends('jev')).toBe(true);
    expect(choiceSpends('llm')).toBe(true);
    // The machine's own settings decide which card is shown picked: the free one on a new machine.
    expect(choiceOf(wardenConfig())).toBe('rules');
  });

  it('writes only the layers on a machine that has a file, and the switch too on one that has none', () => {
    const base = wardenConfig({ accounts: [] });
    // A pair the file already holds is not written again (a page saved untouched writes nothing new).
    expect(patchFor('rules', { base })).toEqual({});
    expect(patchFor('jev', { base })).toEqual({ layers: { jev: true, llm: false } });
    expect(patchFor('rules', { base, fresh: true })).toEqual({ enabled: true, layers: { jev: false, llm: false } });
    expect(patchFor('jev')).toEqual({ layers: { jev: true, llm: false } });
  });

  it('turns a switched-off Warden on when a card is chosen, and says so only through the switch key', () => {
    const base = wardenConfig({ enabled: false, accounts: [] });
    expect(patchFor('jev', { base })).toEqual({ enabled: true, layers: { jev: true, llm: false } });
  });

  it('writes the chosen account first, keeps the others, and the limit only when it changed', () => {
    const base = wardenConfig({ accounts: [{ agent: 'other' }] });
    const patch = patchFor('llm', { base, llm: { agent: 'larch', model: 'larch-small', dailyUsd: 3 } });
    expect(patch).toEqual({
      layers: { jev: true, llm: true },
      accounts: [{ agent: 'larch', model: 'larch-small' }, { agent: 'other' }],
      caps: { investigationUsdPerDay: 3 },
    });
    const same = patchFor('llm', {
      base: wardenConfig({ accounts: [{ agent: 'larch', model: 'larch-small' }] }),
      llm: { agent: 'larch', model: 'larch-small', dailyUsd: 2 },
    });
    expect(same).toEqual({ layers: { jev: true, llm: true } });
  });

  it('never writes a key or the Jev reference: only its own keys', () => {
    const patch = patchFor('llm', { base: wardenConfig({ accounts: [] }), llm: { agent: 'larch', dailyUsd: 5 } });
    expect(Object.keys(patch).sort()).toEqual(['accounts', 'caps', 'layers']);
    expect(JSON.stringify(patch)).not.toContain('secret');
    expect(JSON.stringify(patch)).not.toContain('JEV_API_KEY');
  });

  it('writes an account with no model when the person leaves the model to the account', () => {
    const patch = patchFor('llm', { base: wardenConfig({ accounts: [] }), llm: { agent: 'larch', dailyUsd: 2 } });
    expect(patch.accounts).toEqual([{ agent: 'larch' }]);
  });

  it('reads the highest layer that is on as the answer', () => {
    expect(choiceOf({ layers: { jev: false, llm: false } })).toBe('rules');
    expect(choiceOf({ layers: { jev: true, llm: false } })).toBe('jev');
    expect(choiceOf({ layers: { jev: false, llm: true } })).toBe('llm');
    expect(choiceOf({ layers: { jev: true, llm: true } })).toBe('llm');
  });
});

describe('the daily limit', () => {
  it('takes dollars and whole cents', () => {
    expect(parseDailyLimit('2')).toEqual({ ok: true, usd: 2 });
    expect(parseDailyLimit(' $0.50 ')).toEqual({ ok: true, usd: 0.5 });
  });

  it('refuses a word, a negative, zero, a fraction of a cent and a silly size, with a sentence', () => {
    for (const typed of ['', 'abc', '-1', '0', '0.001', '1001', '1e3']) {
      const read = parseDailyLimit(typed);
      expect(read.ok, typed).toBe(false);
      expect(read.ok ? '' : read.why.length, typed).toBeGreaterThan(0);
    }
  });
});

describe('the model suggested for an investigation', () => {
  const model = (id: string, tier?: 'best' | 'balanced' | 'fast', available = true) => ({
    id,
    available,
    ...(tier === undefined ? {} : { tier }),
  });

  it('takes the fast tier first, never the best', () => {
    expect(suggestSmallModel([model('big', 'best'), model('mid', 'balanced'), model('tiny', 'fast')])).toBe('tiny');
  });

  it('takes a balanced one when no fast one is listed, and nothing when only the best is', () => {
    expect(suggestSmallModel([model('big', 'best'), model('mid', 'balanced')])).toBe('mid');
    expect(suggestSmallModel([model('big', 'best')])).toBeUndefined();
  });

  it('reads a small name when the catalog gives no tier, and passes over a largest name', () => {
    expect(suggestSmallModel([model('acme-opus-9'), model('acme-haiku-9')])).toBe('acme-haiku-9');
    expect(suggestSmallModel([model('acme-flash-2'), model('acme-mini-2')])).toBe('acme-flash-2');
    expect(suggestSmallModel([model('acme-opus-9'), model('acme-pro-9')])).toBeUndefined();
  });

  it('skips a model that cannot be used now, and has no suggestion for no models', () => {
    expect(suggestSmallModel([model('tiny', 'fast', false), model('mid', 'balanced')])).toBe('mid');
    expect(suggestSmallModel([])).toBeUndefined();
  });
});

describe('the line about a change that may wait for the owner', () => {
  const base = wardenConfig({ accounts: [] });

  it('says nothing for the free card', () => {
    expect(heldLine('rules', base, undefined)).toBeUndefined();
  });

  it('says a paid layer being turned on can wait for the owner, and the Warden goes on with what it has', () => {
    const line = heldLine('jev', base, undefined);
    expect(line).toContain('can wait for your OK');
    expect(line).toContain('goes on with what it has');
  });

  it('names a raised limit, and says nothing for a card that is already on at the same limit', () => {
    const on = wardenConfig({ accounts: [], layers: { jev: true, llm: true } });
    expect(heldLine('llm', on, 5)).toContain('Raising the daily limit');
    expect(heldLine('llm', on, 2)).toBeUndefined();
    expect(heldLine('llm', on, 1)).toBeUndefined();
  });

  it('says it on a machine with no file, where every paid card turns something on', () => {
    expect(heldLine('llm', undefined, 2)).toContain('can wait for your OK');
  });
});

describe('whether warden.yaml is already on the machine', () => {
  it('counts any file that exists, whatever it says', () => {
    expect(wardenFileExists({ exists: true })).toBe(true);
    expect(wardenFileExists({ exists: false })).toBe(false);
  });
});
