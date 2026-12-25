import { describe, expect, test } from 'bun:test';
import { approvalWords, openLooseningAct } from '../../contract/index.ts';

const demandOf = (subject: string | undefined, summary: string | undefined): Record<string, unknown> => {
  // A governed device holding no proof: the act is refused with the demand it names.
  const call = { governance: { governed: true }, claimFreshStepUp: () => false } as never;
  const opened = openLooseningAct(call, 'save this change', subject, summary);
  if (!('refused' in opened)) throw new Error('expected a refusal');
  return (JSON.parse(String(opened.refused.body)) as { demand: Record<string, unknown> }).demand;
};

describe('the words a passkey window shows for one staged change', () => {
  test('lines are joined with a line break, in order', () => {
    expect(approvalWords(['Move runtime a from login x to login y', 'Running sessions keep the old setup.'])).toBe(
      'Move runtime a from login x to login y\nRunning sessions keep the old setup.',
    );
  });

  test('a line break, tab or control character inside a name stays inside its own line', () => {
    expect(approvalWords(['Name runtime a "Fake\nSecond line\tx\u0000y"'])).toBe(
      'Name runtime a "Fake Second line x y"',
    );
  });

  test('over 256 characters is cut at a whole line, never inside a line', () => {
    const first = 'Send the key of login a to https://new.example';
    const long = `${'word '.repeat(60)}end`;
    const words = approvalWords([first, long, 'short']);
    expect(words).toBe(first);
    expect(approvalWords([first, 'x'.repeat(200), 'y'.repeat(200)])).toBe(`${first}\n${'x'.repeat(200)}`);
  });

  test('a first line that is alone too long is cut with an ellipsis; nothing at all gives nothing', () => {
    const words = approvalWords(['a'.repeat(400)]) ?? '';
    expect(words.length).toBe(256);
    expect(words.endsWith('…')).toBe(true);
    expect(approvalWords([undefined, ' \n '])).toBeUndefined();
  });
});

describe('the demand of a loosening act carries the words only for a change bound to its id', () => {
  test('with a subject the words ride in the demand next to the subject', () => {
    expect(demandOf('chg-1', 'Remove runtime a')).toMatchObject({
      act: 'loosen-config',
      subject: 'chg-1',
      summary: 'Remove runtime a',
    });
  });

  test('an import (no subject) never carries words', () => {
    expect(demandOf(undefined, 'Import this machine’s setup')).not.toHaveProperty('summary');
  });

  test('without words the demand is what it was', () => {
    expect(demandOf('chg-1', undefined)).not.toHaveProperty('summary');
  });
});
