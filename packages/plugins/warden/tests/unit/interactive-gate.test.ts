import { describe, it } from 'bun:test';
import should from 'should';
import type { FerretHarness, FerretsApi } from '@ferretry/core-ferrets/contract';
import { ferretScreenState } from '../../daemon/screen-state.ts';
import {
  INTERACTIVE_ANSWERS,
  interactiveMayPress,
  isDriven,
  type ScreenFacts,
  screenState,
  stateAllows,
} from '../../daemon/lib/index.ts';
import { CLAUDE_DIALOG_RULES, CODEX_DIALOG_RULES } from '../support/dialog-rules.ts';

/** The owner's list of what Warden answers in a ferret the owner drives (design 16 Dec 2026), read as data. */

const CLEAR: ScreenFacts = { accountsHold: false, viewers: 0, watchers: 0, pages: 0, typing: false };

describe('the list', () => {
  it('should hold the design’s seven items, in order, each named once', () => {
    // Assert
    should(INTERACTIVE_ANSWERS.map(answer => answer.item)).eql([1, 2, 3, 4, 5, 6, 7]);
  });

  it('should say, for every item, which reader answers it today or that there is none yet', () => {
    // Assert
    should(INTERACTIVE_ANSWERS.map(answer => `${answer.item}:${answer.reader.kind}`)).eql([
      '1:mechanical-prompt',
      '2:auto-move',
      '3:dialog-rules',
      '4:mechanical-prompt',
      '5:dialog-rules',
      '6:mailbox',
      '7:command-prompt',
    ]);
  });

  it('should name only rules the harness plugins really provide', () => {
    // Arrange
    const provided = new Set([...CLAUDE_DIALOG_RULES, ...CODEX_DIALOG_RULES].map(rule => rule.id));

    // Assert
    for (const answer of INTERACTIVE_ANSWERS)
      if (answer.reader.kind === 'dialog-rules')
        for (const id of answer.reader.ruleIds) should(provided.has(id)).equal(true);
  });

  it('should press a listed BUILT-IN rule and never an unlisted one, a hook-trust rule, a taught id or a taught rule that reuses a listed id', () => {
    // Assert
    for (const id of [
      'claude-mcp-servers',
      'claude-settings-error',
      'claude-lsp-recommendation',
      'claude-chrome-notice',
      'codex-update',
      'codex-model-successor',
    ])
      should(interactiveMayPress(id, true)).equal(true);
    for (const id of ['claude-dangerous-rm', 'codex-hooks-review', 'codex-hooks-list', 'taught-anything', ''])
      should(interactiveMayPress(id, true)).equal(false);
    // The same ids written by hand in the owner's `warden-dialogs.yaml` are not the built-in rules the list is about.
    for (const id of ['claude-mcp-servers', 'codex-update', 'codex-model-successor'])
      should(interactiveMayPress(id, false)).equal(false);
  });

  it('should read a ferret as the owner’s unless it is known to be autonomous', () => {
    // Assert
    should(isDriven('interactive')).equal(true);
    should(isDriven(undefined)).equal(true);
    should(isDriven('auto')).equal(false);
  });
});

describe('the screen state', () => {
  it('should be idle only when every fact is read and clear', () => {
    // Assert
    should(screenState(CLEAR)).equal('idle');
  });

  it('should be held for any of the owner’s things, however the rest reads', () => {
    // Assert
    should(screenState({ ...CLEAR, accountsHold: true })).equal('held');
    should(screenState({ ...CLEAR, viewers: 1 })).equal('held');
    should(screenState({ ...CLEAR, pages: 2 })).equal('held');
    should(screenState({ ...CLEAR, watchers: 1 })).equal('held');
    should(
      screenState({ accountsHold: true, viewers: undefined, watchers: 0, pages: undefined, typing: undefined }),
    ).equal('held');
    should(screenState({ ...CLEAR, viewers: 1, typing: true })).equal('held');
  });

  it('should be held, not unknown, when the ferret’s own pane could not be read for who is looking at it', () => {
    // Assert
    should(screenState({ ...CLEAR, watchers: undefined })).equal('held');
    should(screenState({ ...CLEAR, watchers: undefined, typing: true })).equal('held');
    should(stateAllows(screenState({ ...CLEAR, watchers: undefined }))).equal('wait');
  });

  it('should be typing when only a person’s keys were seen', () => {
    // Assert
    should(screenState({ ...CLEAR, typing: true })).equal('typing');
  });

  it('should be unknown when any fact could not be read, never idle', () => {
    // Assert
    for (const key of ['accountsHold', 'viewers', 'pages', 'typing'] as const)
      should(screenState({ ...CLEAR, [key]: undefined })).equal('unknown');
  });

  it('should allow a press only when idle, wait on a person and tell on a blind spot', () => {
    // Assert
    should(stateAllows('idle')).equal('press');
    should(stateAllows('held')).equal('wait');
    should(stateAllows('typing')).equal('wait');
    should(stateAllows('unknown')).equal('tell');
  });
});

describe('the screen state of a real ferret', () => {
  const ferretsWith = (observe: FerretHarness['observe'] | 'no-harness'): Pick<FerretsApi, 'harness'> => ({
    harness: async () => (observe === 'no-harness' ? undefined : ({ observe } as unknown as FerretHarness)),
  });
  const seen = (typing?: boolean) =>
    (async () => ({ ok: true, value: typing === undefined ? {} : { typing } })) as unknown as FerretHarness['observe'];
  const readers = (over: Partial<Parameters<typeof ferretScreenState>[1]> = {}) => ({
    accountsHold: () => false as boolean | undefined,
    viewers: async () => 0 as number | undefined,
    ownPane: async () => 0 as number | undefined,
    pages: async () => 0 as number | undefined,
    ...over,
  });

  it('should be idle when nothing is held and the pane shows no typing', async () => {
    // Assert
    should(await ferretScreenState(ferretsWith(seen()), readers())('f1')).equal('idle');
    should(await ferretScreenState(ferretsWith(seen(false)), readers())('f1')).equal('idle');
  });

  it('should be typing when the runner saw a person’s keys, and held when a terminal is open', async () => {
    // Assert
    should(await ferretScreenState(ferretsWith(seen(true)), readers())('f1')).equal('typing');
    should(await ferretScreenState(ferretsWith(seen(false)), readers({ viewers: async () => 1 }))('f1')).equal('held');
    should(await ferretScreenState(ferretsWith(seen(false)), readers({ accountsHold: () => true }))('f1')).equal(
      'held',
    );
  });

  it('should be held when the Console is open or a tmux client is attached on the ferret’s own pane, typing or not', async () => {
    // Assert
    should(await ferretScreenState(ferretsWith(seen(false)), readers({ ownPane: async () => 1 }))('f1')).equal('held');
    should(await ferretScreenState(ferretsWith(seen(false)), readers({ ownPane: async () => 2 }))('f1')).equal('held');
  });

  it('should be held, never idle, when the read of the ferret’s own pane failed or threw', async () => {
    // Assert
    should(await ferretScreenState(ferretsWith(seen(false)), readers({ ownPane: async () => undefined }))('f1')).equal(
      'held',
    );
    should(
      await ferretScreenState(
        ferretsWith(seen(false)),
        readers({
          ownPane: async () => {
            throw new Error('tmux gone');
          },
        }),
      )('f1'),
    ).equal('held');
  });

  it('should be unknown when the pane, the terminals, the pages or Accounts could not be read', async () => {
    // Arrange
    const refused = (async () => ({ ok: false, error: { refused: 'no_pane' } })) as unknown as FerretHarness['observe'];
    const thrown = (async () => {
      throw new Error('gone');
    }) as unknown as FerretHarness['observe'];

    // Assert
    should(await ferretScreenState(ferretsWith(refused), readers())('f1')).equal('unknown');
    should(await ferretScreenState(ferretsWith(thrown), readers())('f1')).equal('unknown');
    should(await ferretScreenState(ferretsWith(undefined as unknown as 'no-harness'), readers())('f1')).equal(
      'unknown',
    );
    should(await ferretScreenState(ferretsWith('no-harness'), readers())('f1')).equal('unknown');
    should(await ferretScreenState({}, readers())('f1')).equal('unknown');
    should(await ferretScreenState(ferretsWith(seen()), readers({ viewers: async () => undefined }))('f1')).equal(
      'unknown',
    );
    should(
      await ferretScreenState(
        ferretsWith(seen()),
        readers({
          pages: async () => {
            throw new Error('x');
          },
        }),
      )('f1'),
    ).equal('unknown');
    should(await ferretScreenState(ferretsWith(seen()), readers({ accountsHold: () => undefined }))('f1')).equal(
      'unknown',
    );
  });
});
