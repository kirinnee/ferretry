import { describe, expect, it } from 'bun:test';
import {
  addRequestOf,
  heldAddWords,
  heldRelockWords,
  makingWords,
  packageNames,
  shellLine,
} from '../../../app/lib/shells-model.ts';
import { type ShellSummary, shellLoosens } from '../../../contract/index.ts';

describe('the Shells tab model', () => {
  it('splits package names on spaces and commas', () => {
    expect(packageNames('git, jq  bun\nripgrep')).toEqual(['git', 'jq', 'bun', 'ripgrep']);
  });

  it('makes a package-list request, a flake request, or says what is missing', () => {
    expect(addRequestOf({ name: 'web', kind: 'packages', source: 'git jq', floating: true })).toEqual({
      ok: true,
      request: { name: 'web', item: { packages: ['git', 'jq'], floating: false } },
    });
    expect(addRequestOf({ name: 'web', kind: 'flake', source: ' github:me/shells#web ', floating: true })).toEqual({
      ok: true,
      request: { name: 'web', item: { flake: 'github:me/shells#web', floating: true } },
    });
    expect(addRequestOf({ name: 'Web', kind: 'flake', source: 'x', floating: false }).ok).toBe(false);
    expect(addRequestOf({ name: 'web', kind: 'packages', source: ' ', floating: false }).ok).toBe(false);
  });

  it('says what a shell is, whether it is pinned and who uses it', () => {
    expect(
      shellLine({ name: 'web', kind: 'flake', locked: true, floating: false, build: 'built', usedBy: ['claude'] }),
    ).toBe('Flake reference · locked · used by claude');
    expect(
      shellLine({ name: 'web', kind: 'packages', locked: false, floating: false, build: 'not-built', usedBy: [] }),
    ).toBe('Package list · not locked · used by nothing yet');
  });

  it('says that the newer lock is being made again, in words of ours, and nothing when it is not', () => {
    const base: ShellSummary = {
      name: 'web',
      kind: 'packages',
      locked: true,
      floating: false,
      build: 'built',
      usedBy: [],
    };
    expect(makingWords(base)).toBeUndefined();
    expect(makingWords({ ...base, making: 'failed' })).toBe(
      'The newer version of this shell could not be fetched yet. It is being made again.',
    );
    expect(makingWords({ ...base, making: 'cannot-build' })).toBe(
      'The newer version of this shell could not be built yet. It is being made again.',
    );
    expect(makingWords({ ...base, gaveUp: true })).toBe(
      'The newer version of this shell could not be built, and nothing tries again by itself. The old version is used. Look at the packages in its file; changing the file tries again.',
    );
    expect(makingWords({ ...base, locked: false, gaveUp: true })).toBe(
      'The newer version of this shell could not be built, and nothing tries again by itself. Look at the packages in its file; changing the file tries again.',
    );
    expect(makingWords({ ...base, making: 'not-made' })).toBe('The newer version of this shell is being made again.');
  });
});

describe('the words after a save that waits for the owner, fed by the REAL held sentences', () => {
  const approvedHash = `sha256-${'A'.repeat(43)}=`;
  const cases = {
    'a new shell': shellLoosens(undefined, { packages: ['git', 'jq'], floating: false }),
    'a changed content': shellLoosens(
      { packages: ['git'], floating: false, approvedHash },
      { packages: ['git'], floating: false, approvedHash: `sha256-${'B'.repeat(43)}=` },
    ),
    'two sentences at once': shellLoosens(
      { packages: ['git'], floating: false, approvedHash },
      { packages: ['git', 'jq'], floating: true, approvedHash: `sha256-${'C'.repeat(43)}=` },
    ),
  };

  for (const [name, held] of Object.entries(cases))
    it(`${name}: each sentence quoted and separated, no sentence sends to Settings, no sentence running into the next`, () => {
      expect(held.length).toBeGreaterThan(0);
      for (const words of [
        heldAddWords('tools', held),
        heldRelockWords('web', held, false),
        heldRelockWords('web', held, true),
      ]) {
        for (const sentence of held) expect(words).toContain(`“${sentence}”`);
        expect(words).not.toContain('Settings');
        expect(words).not.toContain('. .');
        expect(words).not.toMatch(/[a-z0-9]\s+It is not/u);
        expect(words).not.toMatch(/Added|Re-locked web/u);
      }
      expect(heldAddWords('tools', held)).toMatch(/^tools is not pinned yet\. /u);
      expect(heldRelockWords('web', held, false)).toMatch(/^web is not pinned yet\. /u);
      expect(heldRelockWords('web', held, true)).toMatch(/^web still uses its old lock\. /u);
      expect(heldAddWords('tools', held)).toContain('press Resolve again on tools, then Re-lock it.');
    });
});
