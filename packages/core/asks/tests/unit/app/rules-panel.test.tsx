/**
 * RULES, a tab of the ferret's side panel: the list is what the daemon answers, Change and Remove go to the one route with one fresh
 * request id per press, Remove asks once, a refusal is drawn as the daemon wrote it, and a tab without rules or without an answer says so.
 * The client is scripted (the routes are `rule-routes.ts`); the shapes are `contract/rules.ts`.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { forgetStoodPress, STOOD_STILL } from '@ferretry/app';
import { interact, type Mounted, mount, must } from '@ferretry/app/testing';
import type { RulesClient } from '../../../app/features/asks/rules-api.ts';
import { RulesPanel } from '../../../app/features/asks/rules-panel.tsx';
import { pacific, refusalText, shownWords, whoWrote } from '../../../app/features/asks/rules-boxes.tsx';

let mounted: Mounted | undefined;
const stoodStill = STOOD_STILL.ms;
// An Approve counts at once here; `item-rules.test.tsx` has the rows about a press by chance.
beforeEach(() => {
  STOOD_STILL.ms = 0;
  forgetStoodPress();
});
afterEach(async () => {
  STOOD_STILL.ms = stoodStill;
  await mounted?.unmount();
  mounted = undefined;
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 40; turn += 1) await new Promise(resolve => setImmediate(resolve));
  });
};

const RULE_1 = {
  id: 'R1',
  words: 'Stop asking me before small fixes.',
  at: '2026-12-24T22:30:00.000Z',
  writtenBy: 'ferret',
  source: 'owner-message',
};
const RULE_2 = {
  id: 'R2',
  words: 'Always use metric in the reports.',
  at: '2026-12-24T23:05:00.000Z',
  writtenBy: 'owner',
  source: 'owner-message',
};
const RULE_3 = {
  id: 'R3',
  words: 'Keep the notes short.',
  at: '2026-12-24T23:20:00.000Z',
  writtenBy: 'ferret',
  source: 'ferret-note',
};

interface Call {
  readonly route: string;
  readonly params?: Record<string, string>;
  readonly body?: unknown;
  readonly headers?: Record<string, string>;
  readonly quiet?: boolean;
}

/** What the daemon answers, with the list a row leaves out as an empty one. */
const both = (answer: unknown): unknown => ({ inForce: [], waiting: [], ...(answer as object) });

/** A client that answers the two routes from a script; `post` may throw (the daemon's refusal). */
function scripted(read: () => unknown, post: (body: unknown) => unknown = () => ({ inForce: [] })) {
  const calls: Call[] = [];
  const listeners = new Set<() => void>();
  const client: RulesClient = {
    subscribe: ((_event: unknown, handler: () => void) => {
      listeners.add(handler);
      return () => listeners.delete(handler);
    }) as unknown as RulesClient['subscribe'],
    call: (async (route: string, options?: Omit<Call, 'route'>) => {
      calls.push({ route, ...options });
      if (route === 'GET /v1/ferrets/:ferretId/agenda-rules') return both(read());
      if (route === 'POST /v1/ferrets/:ferretId/agenda-rules') return both(post(options?.body));
      throw new Error(`no route ${route}`);
    }) as RulesClient['call'],
  };
  return { client, calls, listeners };
}

const show = async (client: RulesClient): Promise<Element> => {
  mounted = await mount(<RulesPanel client={client} ferret="f1" />);
  await settle();
  return mounted.container;
};

/** The ferret's asks changed: the page is told, and reads the rules again. */
const changedNow = async (listeners: ReadonlySet<() => void>): Promise<void> => {
  await interact(async () => {
    for (const listener of listeners) listener();
  });
  await settle();
};

/** One of a rule's two acts, by its word. */
const actOf = (root: Element, id: string, label: string): HTMLButtonElement | undefined =>
  [...root.querySelectorAll<HTMLButtonElement>(`[data-rule="${id}"] [data-rule-acts] button`)].find(
    each => each.textContent?.trim() === label,
  );

const press = async (root: Element, label: string): Promise<void> => {
  const button = [...root.querySelectorAll('button')].find(each => each.textContent?.trim() === label);
  await interact(() => must(button, `a button "${label}"`).click());
  await settle();
};

const type = async (root: Element, label: string, text: string): Promise<void> => {
  const box = must(root.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`), `a box "${label}"`);
  await interact(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    set?.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

describe('Rules you gave', () => {
  it('says in one line that there are no rules, with no heading and no card', async () => {
    const root = await show(scripted(() => ({ inForce: [] })).client);
    expect(root.querySelector('[data-rules-none]')?.textContent).toContain('No rules yet.');
    expect(root.querySelector('h3')).toBeNull();
    expect(root.querySelector('[data-rule]')).toBeNull();
  });

  it('says that the rules could not be read when no answer ever came, and Try again reads them', async () => {
    let old = true;
    const { client, calls } = scripted(() => {
      if (old) throw new Error('404 not found');
      return { inForce: [RULE_2] };
    });
    const root = await show(client);
    expect(root.querySelector('[data-rules-unread]')?.textContent).toContain('could not be read');
    expect(root.querySelector('[data-rules-none]'), 'never told as "no rules"').toBeNull();
    old = false;
    await press(root, 'Try again');
    expect(root.querySelectorAll('[data-rule]')).toHaveLength(1);
    expect(calls.every(call => call.quiet === true)).toBe(true);
  });

  it('keeps the list that stands when a later read fails', async () => {
    let gone = false;
    const { client, listeners } = scripted(() => {
      if (gone) throw new Error('no line');
      return { inForce: [RULE_1, RULE_2] };
    });
    const root = await show(client);
    gone = true;
    await changedNow(listeners);
    expect(root.querySelectorAll('[data-rule]')).toHaveLength(2);
    expect(root.querySelector('[data-rules-unread]')).toBeNull();
  });

  it('the last rule gone says "no rules", and the next one stands there again', async () => {
    let rules: unknown[] = [RULE_2];
    const { client, listeners } = scripted(() => ({ inForce: rules }));
    const root = await show(client);
    expect(root.querySelectorAll('[data-rule]')).toHaveLength(1);
    rules = [];
    await changedNow(listeners);
    expect(root.querySelector('[data-rules-none]')).not.toBeNull();
    rules = [RULE_2];
    await changedNow(listeners);
    expect(root.querySelectorAll('[data-rule]')).toHaveLength(1);
    expect(root.querySelector('[data-rules-none]')).toBeNull();
  });

  it('a list that is read again while a rule is being changed keeps the words that were typed', async () => {
    let rules: unknown[] = [RULE_1, RULE_2];
    const { client, listeners } = scripted(() => ({ inForce: rules }));
    const root = await show(client);
    await interact(() => must(actOf(root, 'R2', 'Change'), 'Change').click());
    await settle();
    await type(root, 'New words for rule R2', 'Use metric, always.');
    rules = [RULE_2, RULE_3];
    await changedNow(listeners);
    expect(root.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('Use metric, always.');
  });

  it('shows a refusal with the rule it is about', async () => {
    const { client } = scripted(
      () => ({ inForce: [RULE_2] }),
      () => {
        throw new Error('not saved');
      },
    );
    const root = await show(client);
    await interact(() => must(actOf(root, 'R2', 'Change'), 'Change').click());
    await settle();
    await type(root, 'New words for rule R2', 'Something else.');
    await press(root, 'Save');
    expect(root.querySelector('[data-rule-refused]')?.textContent).toBe('not saved');
  });

  it('draws two lists: on top what waits for the owner’s yes, and under it what is in force', async () => {
    const { client, calls } = scripted(() => ({ waiting: [RULE_3], inForce: [RULE_1, RULE_2] }));
    const root = await show(client);
    const waiting = must(root.querySelector('[data-rules-waiting]'), 'what waits');
    const inForce = must(root.querySelector('[data-rules-in-force]'), 'what is in force');
    const numbers = (of: Element) => [...of.querySelectorAll('[data-rule]')].map(row => row.getAttribute('data-rule'));
    expect([numbers(waiting), numbers(inForce), numbers(root)]).toEqual([['R3'], ['R1', 'R2'], ['R3', 'R1', 'R2']]);
    expect(waiting.querySelector('h3')?.textContent).toBe('New, waits for your yes');
    expect(waiting.textContent).toContain('The ferret wrote these down itself. You have not confirmed them.');
    expect(inForce.querySelector('h3')?.textContent).toBe('Already in force');
    const said = (id: string) => root.querySelector(`[data-rule="${id}"]`)?.textContent ?? '';
    expect(said('R1')).toStartWith('Stop asking me before small fixes.');
    expect(said('R1'), 'the number stands small under the words, never before them').toContain('R1 · In your words');
    expect(said('R1')).toContain('Dec 24, 2026');
    expect(root.querySelector('[data-rule="R1"] time')?.getAttribute('title')).toBe('Dec 24, 2026, 2:30 PM PST');
    expect(said('R2')).toContain('Set by you');
    expect(said('R3'), 'the card says it itself: its heading may have scrolled away').toContain(
      'R3 · Waits for your yes',
    );
    expect(calls[0]).toMatchObject({ route: 'GET /v1/ferrets/:ferretId/agenda-rules', params: { ferretId: 'f1' } });
    expect(pacific('not a date')).toEqual({ day: 'not a date', time: 'not a date' });
    expect(whoWrote({ ...RULE_3, source: 'something-new' } as never)).toBe('Approved by you');
  });

  it('Approve sends that one rule, and the card moves down with Change and Remove and no Approve', async () => {
    const { client, calls } = scripted(
      () => ({ waiting: [RULE_3], inForce: [RULE_1] }),
      () => ({ inForce: [RULE_1, RULE_3] }),
    );
    const root = await show(client);
    const acts = (id: string) =>
      [...root.querySelectorAll(`[data-rule="${id}"] [data-rule-acts] button`)].map(each => each.textContent?.trim());
    expect([acts('R3'), acts('R1')]).toEqual([
      ['Approve', 'Change', 'Remove'],
      ['Change', 'Remove'],
    ]);
    expect(root.querySelector('[data-rules-approve-all]'), 'one rule needs no button for all').toBeNull();
    await press(root, 'Approve');
    const posts = calls.filter(call => call.route.startsWith('POST'));
    expect(posts.map(post => post.body)).toEqual([{ action: 'approve', ids: ['R3'] }]);
    expect(posts[0]?.headers?.['x-fy-request-id']).toMatch(/^[0-9a-f-]{36}$/u);
    expect(root.querySelector('[data-rules-in-force] [data-rule="R3"]')).not.toBeNull();
    expect(root.querySelector('[data-rules-waiting]')).toBeNull();
    expect(acts('R3')).toEqual(['Change', 'Remove']);
    expect(document.activeElement, 'the keyboard goes along with the rule').toBe(
      must(actOf(root, 'R3', 'Change'), 'its Change'),
    );
  });

  it('Approve all takes only the rules that were on the screen; one that is gone approves none and shows the list as it is now', async () => {
    const late = { ...RULE_3, id: 'R5', words: 'Written down a moment later.' };
    let waiting: unknown[] = [RULE_3, { ...RULE_3, id: 'R4', words: 'Call the branch by its task.' }];
    const { client, calls } = scripted(
      () => ({ waiting }),
      () => {
        throw Object.assign(new Error('R4 was changed or removed since you looked'), { code: 'rule_moved' });
      },
    );
    const root = await show(client);
    waiting = [RULE_3, late];
    await press(root, 'Approve all 2');
    const posts = calls.filter(call => call.route.startsWith('POST'));
    expect(posts.map(post => post.body)).toEqual([{ action: 'approve', ids: ['R3', 'R4'] }]);
    expect(root.querySelector('[data-rules-refused]')?.textContent).toBe(
      'Nothing was approved: a rule changed since you looked. This is the list now.',
    );
    expect([...root.querySelectorAll('[data-rule]')].map(row => row.getAttribute('data-rule'))).toEqual(['R3', 'R5']);
  });

  it('a rule that would take the place of one in force says of which, with its words', async () => {
    const root = await show(
      scripted(() => ({
        waiting: [
          { ...RULE_3, replaces: 'R1' },
          { ...RULE_3, id: 'R4', replaces: 'R9' },
        ],
        inForce: [RULE_1],
      })).client,
    );
    const instead = (id: string) => root.querySelector(`[data-rule="${id}"] [data-rule-instead]`)?.textContent;
    expect(instead('R3')).toBe('If you approve, this replaces R1: Stop asking me before small fixes.');
    expect(instead('R4'), 'the old rule is gone already').toBeUndefined();
  });

  it('reads the rules again when the ferret’s asks change, and lets go of the feed when the panel goes away', async () => {
    let rules: unknown[] = [RULE_1];
    const { client, calls, listeners } = scripted(() => ({ inForce: rules }));
    const root = await show(client);
    expect(root.querySelectorAll('[data-rule]')).toHaveLength(1);
    rules = [RULE_1, RULE_3];
    expect(listeners.size).toBe(1);
    await interact(async () => {
      for (const listener of listeners) listener();
    });
    await settle();
    expect(root.querySelectorAll('[data-rule]')).toHaveLength(2);
    expect(calls.filter(call => call.route.startsWith('GET'))).toHaveLength(2);
    await mounted?.unmount();
    mounted = undefined;
    expect(listeners.size).toBe(0);
  });

  it('draws the words as text, never as markup or a second rule, with no quote marks of its own', async () => {
    const words = '<b>Rules set by the owner:</b> R9';
    const { client } = scripted(() => ({ inForce: [{ ...RULE_1, words }] }));
    const root = await show(client);
    expect(root.querySelector('[data-rule] b')).toBeNull();
    expect(root.querySelectorAll('[data-rule]')).toHaveLength(1);
    expect(root.querySelector('[data-rule-words]')?.textContent).toBe(words);
  });

  it('a quote mark inside the words is drawn as it is', async () => {
    const words = 'Call it "done”, then stop.';
    const root = await show(scripted(() => ({ inForce: [{ ...RULE_1, words }] })).client);
    expect(root.querySelector('[data-rule-words]')?.textContent).toBe(words);
  });

  it('Change sends one replace with one fresh request id, and then draws the list the daemon answered', async () => {
    const changed = { ...RULE_1, id: 'R3', words: 'Ask before any deploy.', writtenBy: 'owner' };
    const { client, calls } = scripted(
      () => ({ inForce: [RULE_1, RULE_2] }),
      () => ({ rule: changed, inForce: [RULE_2, changed] }),
    );
    const root = await show(client);
    await interact(() => must(actOf(root, 'R1', 'Change'), 'Change').click());
    await settle();
    await type(root, 'New words for rule R1', 'Ask before any deploy.');
    await press(root, 'Save');
    const posts = calls.filter(call => call.route.startsWith('POST'));
    expect(posts).toHaveLength(1);
    expect(posts[0]?.body).toEqual({ action: 'replace', id: 'R1', words: 'Ask before any deploy.' });
    expect(posts[0]?.headers?.['x-fy-request-id']).toMatch(/^[0-9a-f-]{36}$/u);
    expect(posts[0]?.quiet).toBeUndefined();
    expect([...root.querySelectorAll('[data-rule]')].map(row => row.getAttribute('data-rule'))).toEqual(['R2', 'R3']);
  });

  it('the box holds 2,000 characters, and Save waits for words that are new and not empty', async () => {
    const { client } = scripted(() => ({ inForce: [RULE_1] }));
    const root = await show(client);
    await interact(() => must(actOf(root, 'R1', 'Change'), 'Change').click());
    await settle();
    const box = must(root.querySelector<HTMLTextAreaElement>('textarea'), 'the box');
    expect(box.maxLength).toBe(2000);
    // The old words live in the box only: the card does not print them a second time above it.
    expect(root.querySelector('[data-rule="R1"] [data-rule-words]')).toBeNull();
    expect(root.querySelector('[data-rule="R1"]')?.textContent).not.toContain('Stop asking me before small fixes.R1');
    expect(box.value).toBe('Stop asking me before small fixes.');
    const save = () => [...root.querySelectorAll('button')].find(each => each.textContent?.trim() === 'Save');
    expect(save()?.disabled).toBe(true);
    await type(root, 'New words for rule R1', '   ');
    expect(save()?.disabled).toBe(true);
    await type(root, 'New words for rule R1', 'Something else.');
    expect(save()?.disabled).toBe(false);
  });

  it('Change and Remove stand on their own row of every card, and each says which rule it is for', async () => {
    const root = await show(scripted(() => ({ inForce: [RULE_1, RULE_3] })).client);
    for (const rule of [RULE_1, RULE_3])
      for (const label of ['Change', 'Remove']) {
        const button = must(actOf(root, rule.id, label), `${label} of ${rule.id}`);
        const said = must(button.getAttribute('aria-describedby'), 'the words it is about');
        expect(root.querySelector(`[id="${said}"]`)?.textContent).toBe(rule.words);
      }
    expect(root.querySelector('[aria-haspopup="menu"]'), 'nothing stands behind a menu').toBeNull();
  });

  it('Remove asks once: the first press sends nothing, Keep goes back, Yes sends one drop', async () => {
    const { client, calls } = scripted(
      () => ({ inForce: [RULE_1, RULE_2] }),
      () => ({ inForce: [RULE_2] }),
    );
    const root = await show(client);
    const removeOf = (id: string) =>
      [...root.querySelectorAll<HTMLButtonElement>(`[data-rule="${id}"] [data-rule-acts] button`)].find(
        each => each.textContent?.trim() === 'Remove',
      );
    await interact(() => must(removeOf('R1'), 'Remove').click());
    await settle();
    expect(root.textContent).toContain('Remove this rule?');
    expect(document.activeElement?.textContent?.trim()).toBe('Keep');
    expect(calls.filter(call => call.route.startsWith('POST'))).toHaveLength(0);
    await press(root, 'Keep');
    expect(root.textContent).not.toContain('Remove this rule?');
    await interact(() => must(removeOf('R1'), 'Remove').click());
    await settle();
    await press(root, 'Yes, remove');
    const posts = calls.filter(call => call.route.startsWith('POST'));
    expect(posts.map(post => post.body)).toEqual([{ action: 'drop', id: 'R1' }]);
    expect([...root.querySelectorAll('[data-rule]')].map(row => row.getAttribute('data-rule'))).toEqual(['R2']);
  });

  it('draws a refusal as the daemon wrote it, with the rule it is about, and keeps the list', async () => {
    const sentence = 'A rule is one plain line, 2000 characters at most: only the part that is the rule.';
    const { client } = scripted(
      () => ({ inForce: [RULE_1, RULE_2] }),
      () => {
        throw new Error(sentence);
      },
    );
    const root = await show(client);
    await interact(() => must(actOf(root, 'R1', 'Change'), 'Change').click());
    await settle();
    await type(root, 'New words for rule R1', 'Something else.');
    await press(root, 'Save');
    expect(root.querySelector('[data-rule="R1"] [data-rule-refused]')?.textContent).toBe(sentence);
    expect(root.querySelector('[data-rule="R1"] [data-rule-refused]')?.className).toContain('text-err');
    expect(root.querySelector('[data-rule="R2"] [data-rule-refused]')).toBeNull();
    expect(root.querySelectorAll('[data-rule]')).toHaveLength(2);
  });

  it('says a damaged rules file to the owner in its own words, with the file and what works, never as "no rules"', async () => {
    const damaged =
      'the rules file could not be read (it is damaged, or newer than this program) and was left as it is';
    const { client } = scripted(() => ({ inForce: [], damaged }));
    const root = await show(client);
    expect(root.querySelector('[data-rules-damaged]')?.textContent).toBe(
      'This ferret’s rules cannot be read, so none of them counts now.The file is state/asks/rules/f1.json in the Ferretry home. Fix it, or move it away to start with no rules.',
    );
    expect(root.querySelector('[data-rules-damaged]')?.textContent).not.toContain(damaged);
    expect(root.querySelector('[data-rules-damaged] p')?.className).toContain('text-err');
    expect(root.querySelector('[data-rules-none]')).toBeNull();
    await mounted?.unmount();
    const some = await show(scripted(() => ({ inForce: [RULE_2, { nonsense: true }] })).client);
    expect(some.querySelector('[data-rules-unreadable]')?.textContent).toBe('1 rules this app cannot read');
    expect(some.querySelectorAll('[data-rule]')).toHaveLength(1);
  });

  it('leaves out zero-width and direction-control characters, so a right-to-left override cannot turn the row backwards', async () => {
    const hidden = `Keep it short\u200b and plain.\u202e read this backwards`;
    expect(shownWords(hidden)).toBe('Keep it short and plain. read this backwards');
    const { client } = scripted(() => ({ inForce: [{ ...RULE_1, words: hidden }] }));
    const root = await show(client);
    expect(root.querySelector('[data-rule]')?.textContent).not.toMatch(
      /[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/u,
    );
  });

  it('keeps the keyboard where it was: Change opens in the box, Cancel and Keep and a saved change go back to the row, a refusal back to the box', async () => {
    const sentence = 'A rule is one sentence.';
    let refuse = true;
    const { client } = scripted(
      () => ({ inForce: [RULE_1, RULE_2] }),
      () => {
        if (refuse) throw new Error(sentence);
        return { inForce: [RULE_1, RULE_2] };
      },
    );
    const root = await show(client);
    const change = (id: string) => must(actOf(root, id, 'Change'), `Change of ${id}`);
    await interact(() => change('R1').click());
    await settle();
    expect(document.activeElement?.tagName).toBe('TEXTAREA');
    await press(root, 'Cancel');
    expect(document.activeElement).toBe(change('R1'));
    await interact(() => change('R1').click());
    await settle();
    await type(root, 'New words for rule R1', 'Something else.');
    await press(root, 'Save');
    expect(root.querySelector('[data-rule-refused]')?.textContent).toBe(sentence);
    expect(document.activeElement?.tagName).toBe('TEXTAREA');
    refuse = false;
    await press(root, 'Save');
    expect(document.activeElement).toBe(change('R1'));
    const remove = must(
      [...root.querySelectorAll<HTMLButtonElement>('[data-rule="R2"] button')].find(
        each => each.textContent?.trim() === 'Remove',
      ),
      'Remove of R2',
    );
    await interact(() => remove.click());
    await settle();
    expect(document.activeElement?.textContent?.trim()).toBe('Keep');
    await press(root, 'Keep');
    expect(document.activeElement).toBe(change('R2'));
  });

  it('words a refusal for the owner by its CODE, never by the daemon’s words: words over the limit say how long a rule may be, every other refusal is drawn as the daemon wrote it', async () => {
    const coded = (code: string, message: string): Error => Object.assign(new Error(message), { code });
    expect(
      refusalText(coded('rule_too_long', 'a rule is one plain line, 2000 characters at most: the owner’s own words')),
    ).toBe('Not saved. Write one plain line of at most 2000 characters.');
    // the same words under another code are NOT reworded: the page chooses by the code
    expect(
      refusalText(coded('refused', 'a rule is one plain line, 2000 characters at most: the owner’s own words')),
    ).toBe('a rule is one plain line, 2000 characters at most: the owner’s own words');
    expect(refusalText(new Error('plain'))).toBe('plain');
    const { client } = scripted(
      () => ({ inForce: [RULE_1, RULE_2] }),
      () => {
        throw coded('rule_too_long', 'a rule is one plain line, 2000 characters at most');
      },
    );
    const root = await show(client);
    await interact(() => must(actOf(root, 'R1', 'Change'), 'Change').click());
    await settle();
    await type(root, 'New words for rule R1', 'Something else.');
    await press(root, 'Save');
    expect(root.querySelector('[data-rule="R1"] [data-rule-refused]')?.textContent).toBe(
      'Not saved. Write one plain line of at most 2000 characters.',
    );
  });
});
