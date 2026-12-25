import { readFileSync } from 'node:fs';
import { Glob } from 'bun';
import { describe, expect, test } from 'bun:test';

/**
 * A harness enters a loop run only when its own registration SAYS it can be trusted with a limit: what its agents inside it do
 * (`agentsInside` held or none) AND that it writes its spend while it works (`spendLive`). Not said = refused before anything is launched.
 * This row reads the REAL list (every file that declares a harness's facts), so a new harness cannot slip in without somebody deciding.
 */
const PLUGINS = new URL('../../../../../../plugins/', import.meta.url).pathname;

/** The files that declare facts, and whether the harness may be a loop member today. */
const DECLARED: Readonly<Record<string, 'member' | 'refused'>> = {
  'claude-code/daemon/lib/harness/facts.ts': 'member',
  'codex/daemon/lib/facts.ts': 'member',
  'ferretry-harness/daemon/lib/home.ts': 'refused',
  'opencode/daemon/lib/home.ts': 'refused',
  'kiro/daemon/lib/home.ts': 'refused',
  'dsh/daemon/lib/home.ts': 'refused',
  'antigravity/daemon/lib/home.ts': 'refused',
  'copilot/daemon/lib/home.ts': 'refused',
  'acp/daemon/lib/harness.ts': 'refused',
};

const declaring = (): string[] =>
  [...new Glob('*/daemon/**/*.ts').scanSync({ cwd: PLUGINS })]
    // A facts literal always holds its catalog half: every file that writes one is found, typed or not.
    .filter(file => /catalogHalf:/u.test(readFileSync(PLUGINS + file, 'utf8')))
    .sort();

describe('which harnesses may be a member of a loop run', () => {
  test('every file that declares a harness’s facts is decided here: a new one turns this red until somebody says', () => {
    expect(declaring()).toEqual(Object.keys(DECLARED).sort());
  });

  for (const [file, verdict] of Object.entries(DECLARED)) {
    test(`${file}: ${verdict === 'member' ? 'says agents held and spend live' : 'does not say both, so a loop refuses it'}`, () => {
      const text = readFileSync(PLUGINS + file, 'utf8');
      const says = /agentsInside: '(held|none)'/u.test(text) && /spendLive: true/u.test(text);
      expect(says).toBe(verdict === 'member');
    });
  }
});
