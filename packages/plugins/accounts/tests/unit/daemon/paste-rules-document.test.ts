import { describe, expect, test } from 'bun:test';
import { DEFAULT_PASTE_RULE_SETTINGS } from '../../../contract/routes/index.ts';
import { RulesDocumentSchema } from '../../../daemon/adapters/secure-copy/file-paste-rules.ts';

describe('the paste rules document (copy-rules.json)', () => {
  test('an empty rule list with the default settings is a document; a key it does not know is refused', () => {
    const document = { v: 1, rules: [], settings: DEFAULT_PASTE_RULE_SETTINGS };
    expect(RulesDocumentSchema.safeParse(document).success).toBe(true);
    expect(RulesDocumentSchema.safeParse({ ...document, extra: 1 }).success).toBe(false);
    expect(RulesDocumentSchema.safeParse({ ...document, v: 2 }).success).toBe(false);
  });
});
