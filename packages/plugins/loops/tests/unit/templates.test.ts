import { describe, expect, test } from 'bun:test';
import { LOOP_TEMPLATE_IDS, LOOP_TEMPLATES, LoopFileSchema, loopTemplate } from '../../contract/index.ts';

describe('the built-in loop templates', () => {
  test('the four named in the plan are all there', () => {
    expect(LOOP_TEMPLATES.map(template => template.id)).toEqual([...LOOP_TEMPLATE_IDS]);
    expect([...LOOP_TEMPLATE_IDS]).toEqual(['review-rounds', 'babysit-pr', 'after-release', 'nightly-bench']);
  });

  test.each(LOOP_TEMPLATES.map(template => [template.id, template] as const))(
    '%s becomes a real loop file once a project and a runtime are named',
    (_id, template) => {
      const file = LoopFileSchema.safeParse({ ...template.body, project: 'unfiled', runtime: 'claude-sonnet' });
      expect(file.success).toBe(true);
      // a template switches nothing on: `enabled` is the owner's switch
      expect(file.success && file.data.enabled).toBe(false);
    },
  );

  test('review-rounds follows PR events with 5 rounds a key and halts after 2 of one failure', () => {
    const body = loopTemplate('review-rounds')?.body;
    expect(body?.on).toEqual({ event: 'pr.opened' });
    expect(body?.stop).toEqual({ maxRuns: 5, haltAfter: 2 });
  });

  test('nightly-bench is 02:00 every day and after-release reacts to a release', () => {
    expect(loopTemplate('nightly-bench')?.body.on).toEqual({ every: '0 2 * * *' });
    expect(loopTemplate('after-release')?.body.on).toEqual({ event: 'release.published' });
    expect(loopTemplate('nope')).toBeUndefined();
  });
});
