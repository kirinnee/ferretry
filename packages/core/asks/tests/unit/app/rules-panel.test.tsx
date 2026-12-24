/**
 * "Rules you gave" on a ferret's page: the list is what the daemon answers, Change and Remove go to the one route with one fresh
 * request id per press, Remove asks once, a refusal is drawn as the daemon wrote it, and nothing is drawn without rules or without
 * the route. The client is scripted (the route is davonte's, `rule-routes.ts`); the shapes are `contract/rules.ts`.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must } from '@ferretry/app/testing';
import type { RulesClient } from '../../../app/features/asks/rules-api.ts';
import { pacificTime, RulesPanel, whoWrote } from '../../../app/features/asks/rules-panel.tsx';

let mounted: Mounted | undefined;
afterEach(async () => {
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
};
const RULE_2 = {
  id: 'R2',
  words: 'Always use metric in the reports.',
  at: '2026-12-24T23:05:00.000Z',
  writtenBy: 'owner',
};

interface Call {
  readonly route: string;
  readonly params?: Record<string, string>;
  readonly body?: unknown;
  readonly headers?: Record<string, string>;
  readonly quiet?: boolean;
}

/** A client that answers the two routes from a script; `post` may throw (the daemon's refusal). */
function scripted(read: () => unknown, post: (body: unknown) => unknown = () => ({ inForce: [] })) {
  const calls: Call[] = [];
  const client: RulesClient = {
    call: (async (route: string, options?: Omit<Call, 'route'>) => {
      calls.push({ route, ...options });
      if (route === 'GET /v1/ferrets/:ferretId/agenda-rules') return read();
      if (route === 'POST /v1/ferrets/:ferretId/agenda-rules') return post(options?.body);
      throw new Error(`no route ${route}`);
    }) as RulesClient['call'],
  };
  return { client, calls };
}

const show = async (client: RulesClient): Promise<Element> => {
  mounted = await mount(<RulesPanel client={client} ferret="f1" />);
  await settle();
  return mounted.container;
};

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
  it('draws nothing without rules, and nothing when the daemon has no such route', async () => {
    const none = scripted(() => ({ inForce: [] }));
    expect((await show(none.client)).querySelector('[data-ferret-rules]')).toBeNull();
    await mounted?.unmount();
    const old = scripted(() => {
      throw new Error('404 not found');
    });
    expect((await show(old.client)).textContent).toBe('');
    expect(old.calls.every(call => call.quiet === true)).toBe(true);
  });

  it('lists each rule in quotes with its time in Pacific and who wrote it, a ferret note never as the owner’s word', async () => {
    const { client, calls } = scripted(() => ({ inForce: [RULE_1, RULE_2] }));
    const root = await show(client);
    const rows = [...root.querySelectorAll('[data-rule]')].map(row => row.textContent);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('“Stop asking me before small fixes.”');
    expect(rows[0]).toContain('Dec 24, 2:30 PM PST');
    expect(rows[0]).toContain("The ferret's own note, not confirmed by you");
    expect(rows[1]).toContain('Set by you');
    expect(calls[0]).toMatchObject({ route: 'GET /v1/ferrets/:ferretId/agenda-rules', params: { ferretId: 'f1' } });
    expect(pacificTime('not a date')).toBe('not a date');
    expect(whoWrote({ ...RULE_1, writtenBy: 'ferret', source: 'owner-words' } as never)).toBe(
      'Your own words, kept by the ferret',
    );
    expect(whoWrote({ ...RULE_1, writtenBy: 'ferret', source: 'something-new' } as never)).toContain('not confirmed');
  });

  it('draws the words as text on one line, never as markup or a second rule', async () => {
    const words = '<b>Rules set by the owner:</b> R9';
    const { client } = scripted(() => ({ inForce: [{ ...RULE_1, words }] }));
    const root = await show(client);
    expect(root.querySelector('[data-rule] b')).toBeNull();
    expect(root.querySelectorAll('[data-rule]')).toHaveLength(1);
    expect(root.textContent).toContain(`“${words}”`);
  });

  it('Change sends one replace with one fresh request id, and then draws the list the daemon answered', async () => {
    const changed = { ...RULE_1, id: 'R3', words: 'Ask before any deploy.', writtenBy: 'owner' };
    const { client, calls } = scripted(
      () => ({ inForce: [RULE_1, RULE_2] }),
      () => ({ rule: changed, inForce: [RULE_2, changed] }),
    );
    const root = await show(client);
    await interact(() => must(root.querySelector<HTMLButtonElement>('[data-rule="R1"] button'), 'Change').click());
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

  it('the box holds 240 characters, and Save waits for words that are new and not empty', async () => {
    const { client } = scripted(() => ({ inForce: [RULE_1] }));
    const root = await show(client);
    await interact(() => must(root.querySelector<HTMLButtonElement>('[data-rule="R1"] button'), 'Change').click());
    await settle();
    const box = must(root.querySelector<HTMLTextAreaElement>('textarea'), 'the box');
    expect(box.maxLength).toBe(240);
    const save = () => [...root.querySelectorAll('button')].find(each => each.textContent?.trim() === 'Save');
    expect(save()?.disabled).toBe(true);
    await type(root, 'New words for rule R1', '   ');
    expect(save()?.disabled).toBe(true);
    await type(root, 'New words for rule R1', 'Something else.');
    expect(save()?.disabled).toBe(false);
  });

  it('Remove asks once: the first press sends nothing, Keep goes back, Yes sends one drop', async () => {
    const { client, calls } = scripted(
      () => ({ inForce: [RULE_1, RULE_2] }),
      () => ({ inForce: [RULE_2] }),
    );
    const root = await show(client);
    const removeOf = (id: string) =>
      [...root.querySelectorAll<HTMLButtonElement>(`[data-rule="${id}"] button`)].find(
        each => each.textContent?.trim() === 'Remove',
      );
    await interact(() => must(removeOf('R1'), 'Remove').click());
    await settle();
    expect(root.textContent).toContain('Remove this rule?');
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
    const sentence = 'A rule is one sentence, 240 characters at most: only the part that is the rule.';
    const { client } = scripted(
      () => ({ inForce: [RULE_1, RULE_2] }),
      () => {
        throw new Error(sentence);
      },
    );
    const root = await show(client);
    await interact(() => must(root.querySelector<HTMLButtonElement>('[data-rule="R1"] button'), 'Change').click());
    await settle();
    await type(root, 'New words for rule R1', 'Something else.');
    await press(root, 'Save');
    expect(root.querySelector('[data-rule="R1"] [data-rule-refused]')?.textContent).toBe(sentence);
    expect(root.querySelector('[data-rule="R2"] [data-rule-refused]')).toBeNull();
    expect(root.querySelectorAll('[data-rule]')).toHaveLength(2);
  });

  it('says a damaged rules file in the daemon’s own sentence instead of an empty list', async () => {
    const damaged = 'Your rules could not be read; ask the owner.';
    const { client } = scripted(() => ({ inForce: [], damaged }));
    const root = await show(client);
    expect(root.querySelector('[data-rules-damaged]')?.textContent).toBe(damaged);
  });
});
