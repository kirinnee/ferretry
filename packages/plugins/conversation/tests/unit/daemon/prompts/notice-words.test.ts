import { describe, expect, test } from 'bun:test';
import { checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import {
  PROMPT_HOW_TO_RESOLVE_TERMINAL,
  promptHowToResolve,
  PROMPT_WHY,
  promptSubject,
} from '../../../../daemon/prompts/lib/prompt-wait.ts';

// The worst input of a card of a wait: the longest name the roster allows, and a ferret with no name at all.
const WORST_NAME = 'Aurelia the second of the very long name that goes on';
const KINDS = ['permission', 'dialog', 'prompt'] as const;

describe('the card of a ferret that waits on the owner says who, and what it needs, in words the owner knows', () => {
  test.each(KINDS)('a %s wait, with the longest name and with none', kind => {
    for (const name of [WORST_NAME, undefined, 'interactive', 'mxko2u9z-c3d4b16d']) {
      const title = promptSubject(name, { kind, prompt: 'a' });
      expect(title.length).toBeLessThanOrEqual(50);
      checkNoticeWords({ title, why: PROMPT_WHY, howToResolve: promptHowToResolve({ kind, prompt: 'a' }) });
    }
  });

  test('the three waits are told apart by what the ferret waits for', () => {
    expect(KINDS.map(kind => promptSubject('willow', { kind, prompt: 'a' }))).toEqual([
      'Willow is waiting for permission',
      'Willow is waiting for your choice',
      'Willow is waiting for your answer',
    ]);
  });
});

test('the words of a screen nobody could read name no word of it, and the terminal where only the terminal answers', () => {
  checkNoticeWords({
    title: promptSubject('willow', { kind: 'prompt', prompt: 'unread' }),
    why: PROMPT_WHY,
    context: 'Ferretry could not read this question.',
    howToResolve: PROMPT_HOW_TO_RESOLVE_TERMINAL,
  });
});
