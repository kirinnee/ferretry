/** A plan hears for which tools there is no answer, whatever the reason: only a tool that was looked for may be "not there". */
import { describe, expect, it } from 'bun:test';
import { harnessFactsOf } from '../../../daemon/lib/service/harness-facts.ts';

describe('what the harnesses give a materialisation', () => {
  for (const reason of ['failed', 'unasked'] as const)
    it(`names a tool without an answer (${reason}), and leaves out the one that was looked for and is not there`, () => {
      const facts = harnessFactsOf({
        locate: () => undefined,
        toolSilent: harness => (harness === 'claude' ? reason : undefined),
      });
      expect(facts).toEqual({ harnessCommands: {}, notLookedFor: ['claude'] });
    });

  it('gives the path of every tool that was found', () => {
    expect(harnessFactsOf({ locate: harness => `/bin/${harness}` })).toMatchObject({
      harnessCommands: { claude: '/bin/claude', codex: '/bin/codex' },
      notLookedFor: [],
    });
  });
});
