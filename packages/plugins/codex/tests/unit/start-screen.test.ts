import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { START_EXPLAINED_MAX } from '@ferretry/core-ferrets/contract';
import { CODEX_OFFLINE_LAUNCH_ERROR } from '@ferretry/plugin-runtimes/contract';
import { codexStartFailure } from '../../daemon/lib/start-screen.ts';

const screen = (name: string): string =>
  readFileSync(join(import.meta.dir, '../fixtures/dialogs', `${name}.txt`), 'utf8');

describe('a failed Codex start says what Codex was showing', () => {
  for (const [name, says] of [
    ['codex-0.145.0-hooks-review', 'review hooks'],
    ['codex-0.156.1-hooks-review-two', 'review hooks'],
    ['codex-0.145.0-sign-in', 'asked to sign in'],
    ['codex-0.156.1-sign-in', 'asked to sign in'],
    ['codex-0.145.0-update', 'offering an update'],
    ['codex-0.156.1-update', 'offering an update'],
    ['codex-0.163.0-directory-trust', 'trust the folder'],
    ['codex-0.163.0-directory-restricted', 'trust the folder'],
    ['codex-0.164.0-model-migration', 'newer model'],
    ['codex-usage-limit-increase', 'usage limit'],
  ] as const)
    test(`${name}: names the question and the next step, and fits the stopped record`, () => {
      // Arrange
      const shown = `${screen(name)}\nFIXTURE_SECRET on another row`;
      // Act
      const sentence = codexStartFailure(shown);
      // Assert
      expect(sentence).toContain('Codex did not take the task');
      expect(sentence).toContain(says);
      expect(sentence).not.toContain('FIXTURE_SECRET');
      expect(sentence?.length).toBeLessThanOrEqual(START_EXPLAINED_MAX);
    });

  test('no network keeps its own sentence, and it wins over a question on the same screen', () => {
    const offline = codexStartFailure('Hooks need review\nError: workspace routing discovery failed');
    expect(offline?.startsWith(CODEX_OFFLINE_LAUNCH_ERROR)).toBe(true);
  });

  test('an idle composer, and the same words inside a sentence, say nothing', () => {
    for (const shown of [
      '',
      '› Ask Codex to do anything\n  ? for shortcuts',
      '› why do my hooks need review before usage limit reached',
    ])
      expect(codexStartFailure(shown)).toBeUndefined();
  });
});
