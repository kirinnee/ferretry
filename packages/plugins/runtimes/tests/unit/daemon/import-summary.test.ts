import { describe, expect, it } from 'bun:test';
import type { ImportPlan } from '../../../daemon/lib/account/import.ts';
import type { AccountModel } from '../../../daemon/lib/account/schema.ts';
import { importedPartLines, importSummary } from '../../../daemon/lib/service/import-summary.ts';

const plan = (
  runtimes: Record<string, { credential: string; profile: string; namedByOwner?: true }>,
  credentials = {},
): ImportPlan => ({ runtimes, credentials }) as unknown as ImportPlan;
const nothing = { credentials: {}, runtimes: {} } as unknown as AccountModel;

describe('importSummary: what an import says it made', () => {
  it('names each runtime in words, never by its stored name', () => {
    const credentials = {
      'claude-you': { harness: 'claude', store: 'host' },
      'codex-you': { harness: 'codex', store: 'host' },
    };
    const said = importSummary(
      'QA Box',
      plan(
        {
          'claude-default': { credential: 'claude-you', profile: 'claude-default' },
          'codex-default': { credential: 'codex-you', profile: 'codex-default' },
        },
        credentials,
      ),
      nothing,
    );
    expect(said).toBe('2 runtimes created on QA Box: ChatGPT, Claude.');
    expect(said).not.toContain('default');
  });

  it('reads a login the plan does not hold from the machine’s own, and says "Imported" when it made no runtime', () => {
    const existing = {
      credentials: { work: { harness: 'claude', store: 'ferretry' } },
      runtimes: {},
    } as unknown as AccountModel;
    expect(importSummary('QA Box', plan({ 'claude-default': { credential: 'work', profile: 'p' } }), existing)).toBe(
      '1 runtime created on QA Box: Claude.',
    );
    // A runtime whose login is nowhere is not named from a guess.
    expect(importSummary('QA Box', plan({ 'claude-default': { credential: 'gone', profile: 'p' } }), nothing)).toBe(
      'Imported into QA Box.',
    );
    expect(importSummary('QA Box', plan({}), nothing)).toBe('Imported into QA Box.');
  });
});

describe('importSummary: says the name the next page says', () => {
  const said = (credentials: Record<string, unknown>, ...ids: string[]) =>
    importSummary(
      'QA Box',
      plan(Object.fromEntries(ids.map(id => [`claude-${id}`, { credential: id, profile: 'p' }])), credentials),
      nothing,
    );

  it('names a host Claude with no label "Claude" and one labelled work "Claude · work", whatever its sign-in comes from', () => {
    expect(said({ a: { harness: 'claude', store: 'host' } }, 'a')).toContain(': Claude.');
    expect(said({ a: { harness: 'claude', store: 'ferretry' } }, 'a')).toContain(': Claude.');
    expect(said({ a: { harness: 'claude', store: 'host', label: 'work' } }, 'a')).toContain(': Claude · work.');
    expect(said({ a: { harness: 'claude', store: 'host' } }, 'a')).not.toContain('sign');
  });

  it('numbers two of a kind, as the Runtimes screens do', () => {
    const both = said(
      { a: { harness: 'claude', store: 'host' }, b: { harness: 'claude', store: 'ferretry' } },
      'a',
      'b',
    );
    expect(both).toContain(': Claude, Claude 2.');
  });
});

describe('importSummary: a runtime the person named', () => {
  it('says the name the person typed, never the generated login words (E-296)', () => {
    const credentials = { 'claude-you': { harness: 'claude', store: 'host' } };
    const made = plan({ 'claude-work': { credential: 'claude-you', profile: 'p', namedByOwner: true } }, credentials);
    expect(importSummary('QA Box', made, nothing)).toBe('1 runtime created on QA Box: claude-work.');
  });
});

describe('importedPartLines: what a plan adds to the parts of a setup', () => {
  const layered = {
    components: [{ kind: 'skills', name: 'claude-skills', value: { items: ['a', 'b'] } }],
    profiles: {
      mine: { layers: ['modelSets/m', 'skills/claude-skills'] },
      fresh: { layers: ['skills/claude-skills'] },
    },
  } as unknown as ImportPlan;
  const existing = { profiles: { mine: { layers: ['modelSets/m'] } } } as unknown as AccountModel;

  it('names each profile as it always has, unless the import is skills-only', () => {
    expect(importedPartLines(layered, existing, false)).toEqual(['Profile mine.', 'Profile fresh.']);
  });

  it('names the skills, then each profile by the layers it gains (a new one by name)', () => {
    expect(importedPartLines(layered, existing, true)).toEqual([
      'Skills claude-skills: a, b.',
      'Profile mine gains skills/claude-skills.',
      'Profile fresh.',
    ]);
  });
});
