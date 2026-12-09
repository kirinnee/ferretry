import { afterEach, describe, test } from 'bun:test';
import { registerComposerQuoteTarget } from '@ferretry/app';
import should from 'should';
import { appDraftToComposer, composeAppDraft } from '../../../../app/composer/mcp-app-draft.ts';

describe('composeAppDraft', () => {
  test('should start a draft with the label, and add under what the person already typed', () => {
    should(composeAppDraft('', 'chart', 'make it blue')).equal('From chart: make it blue');
    should(composeAppDraft('  \n', 'chart', 'hi')).equal('From chart: hi');
    should(composeAppDraft('my note  \n', 'chart', 'hi')).equal('my note\n\nFrom chart: hi');
  });
});

describe('appDraftToComposer', () => {
  const cleanups: (() => void)[] = [];
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });
  const open = (ferretId: string, draft: string) => {
    const state = { draft, focus: undefined as boolean | undefined, note: undefined as string | undefined };
    cleanups.push(
      registerComposerQuoteTarget({
        daemonId: 'd1',
        draft: () => state.draft,
        ferretId,
        replaceDraft: (next, options) => {
          state.draft = next;
          state.focus = options?.focus;
          state.note = options?.note;
        },
      }),
    );
    return state;
  };

  test('should put the words in that ferret’s own message box (a draft, never a send)', () => {
    const box = open('f1', 'typed');

    appDraftToComposer('d1', 'f1')({ from: 'chart', text: 'more' });

    should(box.draft).equal('typed\n\nFrom chart: more');
  });

  test('should deliver it WITHOUT taking focus, and say where the words came from', () => {
    const box = open('f1', '');

    appDraftToComposer('d1', 'f1')({ from: 'chart', text: 'more' });

    should(box.focus).equal(false);
    should(box.note).containEql('chart');
  });

  test('should do nothing for a ferret with no message box open, and never reach another ferret’s box', () => {
    const other = open('other', '');

    appDraftToComposer('d1', 'f1')({ from: 'chart', text: 'x' });

    should(other.draft).equal('');
  });
});
