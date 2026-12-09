import { describe, expect, test } from 'bun:test';
import { LOOP_TEMPLATES, type LoopTemplate } from '../../../contract/index.ts';
import {
  buildEdit,
  buildNew,
  findTemplate,
  formFromLoop,
  formFromTemplate,
  looseningOf,
  triggerOf,
} from '../../../app/lib/vm-form.ts';
import { loopRow } from '../../support/app-fixtures.ts';

const template = findTemplate('review-rounds') as LoopTemplate;

describe('a form from a template', () => {
  test('fills title, goal, trigger and brief; project and runtime are the person’s', () => {
    expect(template).toBeDefined();
    if (template === undefined) return;
    const form = formFromTemplate(template, 'unfiled', 'claude-sonnet');
    expect(form).toMatchObject({
      title: 'Review rounds for my PRs',
      kind: 'event',
      trigger: 'pr.opened',
      project: 'unfiled',
      tz: '',
      card: '',
    });
    expect(findTemplate('nope')).toBeUndefined();
  });

  test('every template makes a form that builds a valid request', () => {
    for (const each of LOOP_TEMPLATES) {
      const built = buildNew(formFromTemplate(each, 'unfiled', 'claude-sonnet'), each.id);
      expect(built.ok).toBe(true);
    }
  });

  test('a template with a zone and a card keeps them', () => {
    const nightly = findTemplate('nightly-bench') as LoopTemplate;
    const tpl = { ...nightly, body: { ...nightly.body, tz: 'UTC', card: '&F8400' } };
    expect(formFromTemplate(tpl, 'unfiled', 'r')).toMatchObject({ tz: 'UTC', card: '&F8400', kind: 'every' });
  });
});

describe('the triggers', () => {
  test.each([
    ['every', ' 0 9 * * * ', { every: '0 9 * * *' }],
    ['event', 'pr.opened', { event: 'pr.opened' }],
    ['after', '10m', { after: '10m' }],
    ['manual', 'ignored', { manual: true }],
  ] as const)('%s', (kind, text, on) => {
    expect(triggerOf(kind, text)).toEqual(on);
  });

  test('a form reads every kind of trigger back', () => {
    for (const [on, kind] of [
      [{ every: '0 9 * * *' }, 'every'],
      [{ event: 'pr.opened' }, 'event'],
      [{ after: '10m' }, 'after'],
      [{ manual: true }, 'manual'],
    ] as const) {
      expect(formFromLoop(loopRow({}, { on })).kind).toBe(kind);
    }
  });
});

describe('the new-loop request', () => {
  test('carries the template, the zone and the card when named; leaves them out when blank', () => {
    const form = { ...formFromTemplate(template, 'unfiled', 'claude-sonnet'), tz: 'UTC', card: '&F8400' };
    const built = buildNew(form, 'review-rounds');
    expect(built.ok && built.value).toMatchObject({
      template: 'review-rounds',
      tz: 'UTC',
      card: '&F8400',
      project: 'unfiled',
    });
    const bare = buildNew({ ...form, tz: '', card: '' }, undefined);
    expect(bare.ok && 'tz' in bare.value).toBe(false);
    expect(bare.ok && 'template' in bare.value).toBe(false);
  });

  test('a problem is said in words, not thrown', () => {
    const blank = buildNew({ ...formFromTemplate(template, 'unfiled', ''), runtime: '' }, undefined);
    expect(blank.ok).toBe(false);
    expect(!blank.ok && blank.problem).toContain('runtime');
    expect(
      buildNew({ ...formFromTemplate(template, 'unfiled', 'r'), kind: 'every', trigger: 'nope' }, undefined).ok,
    ).toBe(false);
  });
});

describe('the edit request and what it loosens', () => {
  const loop = loopRow();
  const base = formFromLoop(loop);

  test('only what changed is sent', () => {
    const built = buildEdit(loop, { ...base, title: 'New title', tz: '', card: '&F8400' });
    expect(built.ok && built.value).toEqual({ title: 'New title', tz: null, card: '&F8400' });
  });

  test('every editable field is compared', () => {
    const built = buildEdit(loop, {
      ...base,
      goal: 'g',
      brief: 'b',
      runtime: 'other',
      kind: 'manual',
      trigger: '',
    });
    expect(built.ok && Object.keys(built.value).sort()).toEqual(['brief', 'goal', 'on', 'runtime']);
    expect(buildEdit(loop, { ...base, trigger: '0 8 * * *' }).ok).toBe(true);
    const withCard = loopRow({}, { card: '&F1' });
    const cleared = buildEdit(withCard, { ...formFromLoop(withCard), card: '' });
    expect(cleared.ok && cleared.value).toEqual({ card: null });
  });

  test('nothing changed, or a bad value, is a problem in words', () => {
    expect(buildEdit(loop, base)).toEqual({ ok: false, problem: 'Nothing was changed.' });
    const bad = buildEdit(loop, { ...base, kind: 'every', trigger: 'nope' });
    expect(bad.ok).toBe(false);
    const badZone = buildEdit(loop, { ...base, runtime: '' });
    expect(!badZone.ok && badZone.problem.length > 0).toBe(true);
  });

  test('a new brief, trigger or zone loosens; a card removal or a title does not say anything risky', () => {
    expect(looseningOf(loop, { brief: 'new' })).toEqual(['brief changed']);
    expect(looseningOf(loop, { on: { every: '0 8 * * *' } })).toEqual(['on changed']);
    expect(looseningOf(loop, { tz: 'UTC' })).toEqual(['tz changed']);
    expect(looseningOf(loop, { tz: null })).toEqual(['tz was dropped']);
    expect(looseningOf(loop, { enabled: false })).toEqual([]);
  });

  test('an edit the schema refuses has nothing to say', () => {
    expect(looseningOf(loop, { runtime: '' })).toEqual([]);
  });
});
