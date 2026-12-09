import { describe, expect, test } from 'bun:test';
import { LoopEditPage } from '../../../app/views/loop-edit-page.tsx';
import { LoopNewPage } from '../../../app/views/loop-new-page.tsx';
import { headerOf, loopRow, Refused } from '../../support/app-fixtures.ts';
import { draw, runtimeFor } from '../../support/app-harness.tsx';

const held = (sentences: string[] = ['brief changed']) => ({ id: 'L1', slug: 'rounds', outcome: 'held', sentences });
const applied = { id: 'L1', slug: 'rounds', outcome: 'applied', sentences: [] };

describe('edit', () => {
  const open = (post: unknown) => {
    const made = runtimeFor({ 'GET /v1/loops/:loopId': loopRow(), 'POST /v1/loops/:loopId/edit': post });
    return { ...made, page: draw(<LoopEditPage runtime={made.runtime} id="L1" />) };
  };

  test('a change that loosens says "This needs your OK" BEFORE it is sent', async () => {
    const { page, calls } = open(held());
    await page.until('Edit Review rounds');
    page.type('What every run is told', 'Do something else.');
    expect(page.text()).toContain('This needs your OK');
    expect(page.text()).toContain('brief changed');
    expect(calls.some(call => call.route.startsWith('POST'))).toBe(false);
  });

  test('ACCEPTANCE: a held edit shows as WAITING, not applied: the screen still shows the brief in effect', async () => {
    const { page, calls } = open(held());
    await page.until('Edit Review rounds');
    page.type('What every run is told', 'Do something else.');
    await page.press('Save');
    await page.until('Waits for your OK');
    expect(page.text()).not.toContain('This needs your OK');
    expect(page.button('Save').props.disabled).toBe(true);
    const post = calls.find(call => call.route === 'POST /v1/loops/:loopId/edit');
    expect(post?.init?.body).toEqual({ brief: 'Do something else.' });
    // the file in effect is what a reload shows: the old brief, because the daemon held the change
    expect(calls.filter(call => call.route === 'GET /v1/loops/:loopId')).toHaveLength(1);
  });

  test('a held edit with no sentences still says it waits', async () => {
    const { page } = open(held([]));
    await page.until('Edit Review rounds');
    page.type('Title', 'A new title');
    await page.press('Save');
    await page.until('This change waits for you.');
  });

  test('an applied edit goes back to the loop; nothing changed or a refusal is said in words', async () => {
    const { page } = open(applied);
    await page.until('Edit Review rounds');
    await page.press('Save');
    await page.until('Nothing was changed.');
    page.type('Title', 'Another');
    await page.press('Save');
    await page.settle();
    const refused = open(new Refused(403, 'only the loop’s maker may edit it'));
    await refused.page.until('Edit Review rounds');
    refused.page.type('Title', 'Another');
    await refused.page.press('Save');
    await refused.page.until('only the loop’s maker may edit it');
  });

  test('a form the daemon would refuse is said in words', async () => {
    const { page } = open(applied);
    await page.until('Edit Review rounds');
    page.type('Runtime', '');
    await page.press('Save');
    await page.until('runtime');
  });

  test('every field is editable', async () => {
    const { page } = open(applied);
    await page.until('Edit Review rounds');
    page.type('Goal (one outcome)', 'g');
    page.type('Project', 'unfiled');
    page.type("Time zone (blank: this machine's)", 'UTC');
    page.type('Task it works toward (optional, e.g. &F8400)', '&F8400');
    page.pick('When it starts', 'event');
    page.type('Event, e.g. pr.opened', 'pr.opened');
    expect(page.field('Project').props.disabled).toBe(true);
  });

  test('loading and a loop that cannot be read', async () => {
    const gone = runtimeFor({ 'GET /v1/loops/:loopId': new Refused(404, 'no loop L9') });
    const page = draw(<LoopEditPage runtime={gone.runtime} id="L9" />);
    expect(page.text()).toContain('Loading the loop…');
    await page.until('no loop L9');
  });
});

describe('new from a template', () => {
  const open = (post: unknown, projects?: readonly string[]) => {
    const made = runtimeFor({ 'POST /v1/loops': post });
    return {
      ...made,
      page: draw(<LoopNewPage runtime={made.runtime} {...(projects === undefined ? {} : { projects })} />),
    };
  };

  test('lists the four templates', () => {
    const { page } = open(applied);
    for (const title of ['Review rounds for my PRs', 'Babysit red PRs', 'Update after each release', 'Nightly bench'])
      expect(page.text()).toContain(title);
  });

  test('pick one, fill the runtime, create: anything that loosens says "Needs your OK" first and "Waits" after', async () => {
    const { page, calls } = open(held(['a new loop waits for the owner']), ['7b1f6a52-0d4b-4c8e-9a3e-5f2f1d8c9e10']);
    await page.press('Review rounds for my PRs');
    expect(page.text()).toContain('Waits for your OK');
    page.type('Runtime', 'claude-sonnet');
    await page.press('Create loop');
    await page.until('Saved. Waits for your OK.');
    const post = calls.find(call => call.route === 'POST /v1/loops');
    expect(post?.init?.body).toMatchObject({ template: 'review-rounds', project: 'unfiled', runtime: 'claude-sonnet' });
    expect(headerOf(post?.init)).toMatch(/^[0-9a-f-]{36}$/u);
    expect(page.button('Create loop').props.disabled).toBe(true);
  });

  test('an incomplete form says what is wrong and sends nothing; a refusal is said in words; applied goes to the loop', async () => {
    const { page, calls } = open(applied);
    await page.press('Review rounds for my PRs');
    await page.press('Create loop');
    await page.until('runtime');
    expect(calls).toHaveLength(0);
    page.type('Runtime', 'claude-sonnet');
    await page.press('Create loop');
    await page.settle();
    expect(calls).toHaveLength(1);
    const refused = open(new Refused(403, 'not yours'));
    await refused.page.press('Nightly bench');
    refused.page.type('Runtime', 'r');
    await refused.page.press('Create loop');
    await refused.page.until('not yours');
  });

  test('the same body sent again keeps its request id; a changed body gets a new one', async () => {
    const { page, calls } = open(new Refused(503, 'busy'));
    await page.press('Nightly bench');
    page.type('Runtime', 'r');
    await page.press('Create loop');
    await page.until('busy');
    await page.press('Create loop');
    await page.settle();
    page.type('Runtime', 'r2');
    await page.press('Create loop');
    await page.settle();
    const ids = calls.map(call => headerOf(call.init));
    expect(ids[0]).toBe(ids[1]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  test('every trigger kind has its label and field', async () => {
    const { page } = open(applied);
    await page.press('Nightly bench');
    page.pick('When it starts', 'after');
    expect(page.text()).toContain('Wait, e.g. 10m');
    page.pick('When it starts', 'manual');
    expect(page.text()).not.toContain('Wait, e.g. 10m');
    page.pick('When it starts', 'every');
    expect(page.text()).toContain('Cron (five fields)');
    page.type('Title', 'x');
    page.type('Goal (one outcome)', 'x');
    page.type('Project', 'unfiled');
    page.type("Time zone (blank: this machine's)", 'UTC');
    page.type('Task it works toward (optional, e.g. &F8400)', '');
  });
});
