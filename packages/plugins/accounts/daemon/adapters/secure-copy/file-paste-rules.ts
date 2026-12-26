import { z } from 'zod';
import { PasteRuleSchema, PasteRuleSettingsSchema } from '../../../contract/routes/index.ts';
import type { PasteRuleDocument, PasteRuleStore } from '../../lib/secure-copy/rules.ts';
import type { StateDocument } from '../state-document.ts';

/** @public The document this file holds, as its reader parses it (named by `scripts/validate/store-schemas.ts`). */
export const RulesDocumentSchema = z.strictObject({
  v: z.literal(1),
  rules: z.array(PasteRuleSchema),
  settings: PasteRuleSettingsSchema,
});

const isPlanRule = (rule: unknown): boolean => typeof rule === 'object' && rule !== null && 'plan' in rule;

const withoutPlanRules = (body: unknown): { readonly kept: unknown; readonly leftoverPlanRules: number } => {
  if (typeof body !== 'object' || body === null || !('rules' in body) || !Array.isArray(body.rules))
    return { kept: body, leftoverPlanRules: 0 };
  const rules: readonly unknown[] = body.rules;
  return {
    kept: { ...body, rules: rules.filter(rule => !isPlanRule(rule)) },
    leftoverPlanRules: rules.filter(isPlanRule).length,
  };
};

/**
 * The owner's pre-approval rules, `state/accounts/copy-rules.json`: routes and counts, never a value. Written
 * atomically. A document that does not parse is an ERROR, not an empty store: the service then holds no rules,
 * so every paste asks the owner. The owner's next change writes a fresh document over the damaged one: that can
 * only drop approvals, never add one.
 */
export class FilePasteRuleStore implements PasteRuleStore {
  constructor(private readonly document: StateDocument) {}

  async read(): Promise<PasteRuleDocument | undefined> {
    const body = await this.document.read();
    if (body === undefined) return undefined;
    // A rule a task plan once wrote here carries a `plan` key: plans are gone, so it is dropped before the parse (and
    // from the file with the next write), counted so the service names it once. Never honoured.
    const { kept, leftoverPlanRules } = withoutPlanRules(body);
    const document = RulesDocumentSchema.parse(kept);
    return {
      rules: document.rules,
      settings: document.settings,
      ...(leftoverPlanRules === 0 ? {} : { leftoverPlanRules }),
    };
  }

  async write(document: PasteRuleDocument): Promise<void> {
    await this.document.write(RulesDocumentSchema.parse({ v: 1, rules: document.rules, settings: document.settings }));
  }
}
