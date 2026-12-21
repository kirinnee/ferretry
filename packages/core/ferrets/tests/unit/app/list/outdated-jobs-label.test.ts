import { describe, expect, it } from 'bun:test';
import { outdatedLabel } from '../../../../app/features/restart-outdated/outdated-model.ts';
import { summary } from './support.ts';

/** The mark says WHY a restart is needed, in the daemon's own words, and joins several reasons. */
describe('the outdated mark', () => {
  it('names the reason the daemon gave', () => {
    expect(
      outdatedLabel(
        summary('a', {
          name: 'a',
          outdated: { reasons: [{ kind: 'harness', words: 'Claude Code was upgraded (2.1.4 → 2.1.9)' }] },
        }),
      ),
    ).toBe('Needs a restart: Claude Code was upgraded (2.1.4 → 2.1.9)');
  });

  it('joins several reasons', () => {
    expect(
      outdatedLabel(
        summary('a', {
          name: 'a',
          outdated: {
            reasons: [
              { kind: 'harness', words: 'Claude Code was upgraded (2.1.4 → 2.1.9)' },
              { kind: 'model', words: 'model changed to sonnet' },
            ],
          },
        }),
      ),
    ).toBe('Needs a restart: Claude Code was upgraded (2.1.4 → 2.1.9); model changed to sonnet');
  });
});
