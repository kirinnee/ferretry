import { describe, it } from 'bun:test';
import should from 'should';
import {
  INPUT_MAX_FIELDS,
  INPUT_MAX_PAGE_FIELDS,
  InputRaiseSchema,
  PageFactsSchema,
  SignInPageStepSchema,
} from '../../../contract/index.ts';
import { pageFacts } from '../daemon/sign-in-run/world.ts';

/** Real page facts with `count` boxes, each its own field id (a split code is one box a digit). */
const boxes = (count: number) => {
  const base = pageFacts(['code']);
  const template = base.fields[0] as (typeof base.fields)[number];
  return {
    ...base,
    fields: Array.from({ length: count }, (_, index) => ({
      ...template,
      fieldId: `code-${String(index + 1)}`,
      backendNodeId: index + 1,
    })),
  };
};

describe('how many boxes a page may show', () => {
  it('should read a code of six small boxes, and up to the longest split code a sign-in step names', () => {
    should(PageFactsSchema.safeParse(boxes(6)).success).equal(true);
    should(PageFactsSchema.safeParse(boxes(INPUT_MAX_PAGE_FIELDS)).success).equal(true);
    should(PageFactsSchema.safeParse(boxes(INPUT_MAX_PAGE_FIELDS + 1)).success).equal(false);
  });

  it('should be the number a sign-in step allows, and leave what a ferret may raise at four', () => {
    const step = (count: number) => ({
      kind: 'code',
      origin: 'https://login.example.com',
      fields: Array.from({ length: count }, () => ({ role: 'code', selector: '#c' })),
    });
    should(SignInPageStepSchema.safeParse(step(INPUT_MAX_PAGE_FIELDS)).success).equal(true);
    should(SignInPageStepSchema.safeParse(step(INPUT_MAX_PAGE_FIELDS + 1)).success).equal(false);
    should(INPUT_MAX_FIELDS).equal(4);
    const raise = (count: number) => ({
      target: { kind: 'terminal', key: 'dev' },
      prompt: 'Code',
      fields: Array.from({ length: count }, (_, index) => ({ id: `f${String(index)}`, sensitivity: 'secret' })),
    });
    should(InputRaiseSchema.safeParse(raise(INPUT_MAX_FIELDS)).success).equal(true);
    should(InputRaiseSchema.safeParse(raise(INPUT_MAX_FIELDS + 1)).success).equal(false);
  });
});
