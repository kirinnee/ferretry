import { describe, expect, test } from 'bun:test';
import { openLooseningAct } from '../../contract/index.ts';

const demandOf = (subject: string | undefined, summary: string | undefined): Record<string, unknown> => {
  // A governed device holding no proof: the act is refused with the demand it names.
  const call = { governance: { governed: true }, claimFreshStepUp: () => false } as never;
  const opened = openLooseningAct(call, 'save this change', subject, summary);
  if (!('refused' in opened)) throw new Error('expected a refusal');
  return (JSON.parse(String(opened.refused.body)) as { demand: Record<string, unknown> }).demand;
};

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
