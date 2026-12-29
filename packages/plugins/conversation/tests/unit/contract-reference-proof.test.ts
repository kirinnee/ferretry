import { describe, expect, test } from 'bun:test';
import { isReferenceProof, referenceProofHookName } from '@ferretry/app';
import {
  CONVERSATION_APP_HOOKS,
  CONVERSATION_REFERENCE_PROOF_HOOKS,
  CONVERSATION_REFERENCE_PROOF_PROJECT_HOOK,
} from '../../contract/index.ts';

const noop = (): undefined => undefined;
const whole = { scope: 'machine', subscribe: () => noop, watch: () => noop, prove: noop, href: noop };

describe('the reference-proof hooks Conversation offers and the shape @ferretry/app reads', () => {
  test('the name the readers use is the name Conversation declares', () => {
    expect(String(CONVERSATION_REFERENCE_PROOF_PROJECT_HOOK)).toBe(referenceProofHookName('project'));
    expect(Object.keys(CONVERSATION_REFERENCE_PROOF_HOOKS).sort()).toEqual(
      ['project', 'task', 'attention', 'topic', 'loop', 'skill', 'terminal', 'browser', 'phone', 'attachment', 'pull']
        .map(kind => referenceProofHookName(kind as 'project'))
        .sort(),
    );
  });

  test('every declared hook is part of the one declaration the app-hooks check reads', () => {
    for (const name of Object.keys(CONVERSATION_REFERENCE_PROOF_HOOKS))
      expect(name in CONVERSATION_APP_HOOKS).toBe(true);
  });

  test('the contract’s narrowing and the app’s agree on a corpus', () => {
    const narrows =
      CONVERSATION_REFERENCE_PROOF_HOOKS[referenceProofHookName('project') as 'conversation.reference-proof.project'];
    const corpus: readonly unknown[] = [
      whole,
      { ...whole, href: undefined, open: noop },
      { ...whole, href: undefined },
      { ...whole, scope: 'ferret' },
      { ...whole, scope: 'world' },
      { ...whole, subscribe: undefined },
      { ...whole, watch: 'x' },
      { ...whole, prove: undefined },
      { ...whole, open: 3 },
      { ...whole, want: 3 },
      { ...whole, want: noop },
      {},
      null,
      undefined,
      'proof',
      noop,
    ];
    for (const value of corpus) expect(narrows(value)).toBe(isReferenceProof(value));
    expect(narrows(whole)).toBe(true);
    expect(narrows({ ...whole, href: undefined })).toBe(false);
    expect(narrows({ ...whole, want: 3 })).toBe(false);
    expect(narrows({ ...whole, want: noop })).toBe(true);
  });
});
