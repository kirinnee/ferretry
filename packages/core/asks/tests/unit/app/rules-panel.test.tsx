/**
 * "Rules you gave" on a ferret's page: the list is what the daemon answers, Change and Remove go to the one route with one fresh
 * request id per press, Remove asks once, a refusal is drawn as the daemon wrote it, and nothing is drawn without rules or without
 * the route. The client is scripted (the routes are `rule-routes.ts`); the shapes are `contract/rules.ts`.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { useState } from 'react';
import { useRulesEntry } from '@ferretry/app';
import { interact, type Mounted, mount, must } from '@ferretry/app/testing';
import type { RulesClient } from '../../../app/features/asks/rules-api.ts';
import {
  isOwners,
  pacificTime,
  quoted,
  refusalText,
  RulesPanel,
  whoWrote,
} from '../../../app/features/asks/rules-panel.tsx';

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
      if (route === 'GET /v1/ferrets/:ferretId/agenda-rules') return read();
      if (route === 'POST /v1/ferrets/:ferretId/agenda-rules') return post(options?.body);
      throw new Error(`no route ${route}`);
    }) as RulesClient['call'],
  };
  return { client, calls, listeners };
}

/** What a menu draws: "Rules (N)", from the entry the panel publishes (the item's "…" and the ferret's Options draw the same). */
function EntryButton() {
  const entry = useRulesEntry('f1');
  return entry === undefined ? null : (
    <button data-rules-entry="" onClick={entry.open} type="button">
      {`Rules (${String(entry.count)})`}
    </button>
  );
}

/** The panel is SHUT and takes no line; most cases below are about the lists, so they open it by the menu's entry first (`shut` leaves it as it comes). */
const show = async (client: RulesClient, shut = false): Promise<Element> => {
  mounted = await mount(
    <>
      <RulesPanel client={client} ferret="f1" />
      <EntryButton />
    </>,
  );
  await settle();
  const entry = mounted.container.querySelector<HTMLButtonElement>('[data-rules-entry]');
  if (!shut && entry !== null) {
    await interact(() => entry.click());
    await settle();
  }
  // The lists are drawn at the body (a portal), the panel's own box and the entry in the container: the body holds both.
  return document.body;
};

/** One of a rule's two acts, by its word (a rule's first button is the "…" of a phone). */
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

  it('is SHUT by default and takes NO line over the message box: the way in is "Rules (N)" in a menu (the ferret’s own notes counted in it), which opens the lists; what must not be missed stays in sight shut', async () => {
    const { client } = scripted(() => ({ inForce: [RULE_1, RULE_2, RULE_3] }));
    const root = await show(client, true);
    expect(root.querySelector('[data-rules-toggle]'), 'no strip any more').toBeNull();
    expect(root.querySelector('[data-ferret-rules]')?.className, 'the shut panel takes no room').toBe('contents');
    expect(root.querySelector('[data-rule]'), 'no rule is drawn before the entry is pressed').toBeNull();
    const entry = must(root.querySelector<HTMLButtonElement>('[data-rules-entry]'), 'the menu entry');
    expect(entry.textContent).toBe('Rules (3)');
    await interact(() => entry.click());
    await settle();
    expect(root.querySelectorAll('[data-rule]')).toHaveLength(3);
    expect(root.querySelector('[data-bottom-sheet]')?.getAttribute('aria-hidden')).toBeNull();
    await mounted?.unmount();
    // A damaged file and rules this app cannot read are said without a tap; one rule is one in the entry.
    const damaged = scripted(() => ({ inForce: [RULE_2, { nonsense: true }], damaged: 'the file could not be read' }));
    const warned = await show(damaged.client, true);
    expect(warned.querySelector('[data-rules-damaged]')).not.toBeNull();
    expect(warned.textContent).toContain('1 rules this app cannot read');
    expect(must(warned.querySelector('[data-rules-entry]'), 'the entry').textContent).toBe('Rules (1)');
    expect(warned.querySelector('[data-rule]')).toBeNull();
  });

  it('two panels of one ferret (the chat’s and the one under an open item) each have an entry: one goes, the way in stays and opens', async () => {
    const { client } = scripted(() => ({ inForce: [RULE_1, RULE_2] }));
    let dropSecond = (): void => {};
    const Both = () => {
      const [second, setSecond] = useState(true);
      dropSecond = () => setSecond(false);
      return (
        <>
          <RulesPanel client={client} ferret="f1" />
          {second ? <RulesPanel client={client} ferret="f1" /> : null}
          <EntryButton />
        </>
      );
    };
    mounted = await mount(<Both />);
    await settle();
    const entry = () => document.body.querySelector<HTMLButtonElement>('[data-rules-entry]');
    expect(entry()?.textContent).toBe('Rules (2)');
    // The item closes: the second panel goes. Its clean-up takes away only its own entry.
    await interact(async () => dropSecond());
    await settle();
    expect(entry()?.textContent, 'the entry of the panel that is left stands').toBe('Rules (2)');
    await interact(() => entry()?.click());
    await settle();
    expect(document.body.querySelectorAll('[data-rule]'), 'and opens the lists').toHaveLength(2);
  });

  it('with the last rule gone the sheet is shut: the next rule, later, does not open it over the page unasked', async () => {
    let rules: unknown[] = [RULE_2];
    const { client, listeners } = scripted(() => ({ inForce: rules }));
    const root = await show(client);
    expect(root.querySelectorAll('[data-rule]')).toHaveLength(1);
    rules = [];
    await interact(async () => {
      for (const listener of listeners) listener();
    });
    await settle();
    expect(root.querySelector('[data-rules-entry]')).toBeNull();
    rules = [RULE_2];
    await interact(async () => {
      for (const listener of listeners) listener();
    });
    await settle();
    expect(root.querySelector('[data-rules-entry]')?.textContent).toBe('Rules (1)');
    expect(root.querySelector('[data-rule]'), 'a new rule opens nothing').toBeNull();
  });

  it('a tap beside the sheet does not lose a rule that is being changed', async () => {
    const { client } = scripted(() => ({ inForce: [RULE_2] }));
    const root = await show(client);
    await interact(() => must(actOf(root, 'R2', 'Change'), 'Change').click());
    await settle();
    await interact(() =>
      must(root.querySelector<HTMLButtonElement>('[aria-label="Close the rules"]'), 'the scrim').click(),
    );
    await settle();
    expect(root.querySelector('textarea'), 'the box is still there').not.toBeNull();
  });

  it('a rule taken away while it is being changed leaves nothing to hold: a tap beside the sheet closes it', async () => {
    let rules: unknown[] = [RULE_1, RULE_2];
    const { client, listeners } = scripted(() => ({ inForce: rules }));
    const root = await show(client);
    await interact(() => must(actOf(root, 'R2', 'Change'), 'Change').click());
    await settle();
    rules = [RULE_1];
    await interact(async () => {
      for (const listener of listeners) listener();
    });
    await settle();
    await interact(() =>
      must(root.querySelector<HTMLButtonElement>('[aria-label="Close the rules"]'), 'the scrim').click(),
    );
    await settle();
    expect(root.querySelector('[data-bottom-sheet]')?.getAttribute('aria-hidden'), 'the sheet is shut').not.toBeNull();
  });

  it('gives no entry without rules: nothing to open', async () => {
    const none = scripted(() => ({ inForce: [] }));
    expect((await show(none.client, true)).querySelector('[data-rules-entry]')).toBeNull();
  });

  it('stays open while a change is being made or refused: a refusal is never shut away', async () => {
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

  it('draws two lists: the rules that are the owner’s, and apart the ferret’s own notes, which allow nothing', async () => {
    const { client, calls } = scripted(() => ({ inForce: [RULE_1, RULE_2, RULE_3] }));
    const root = await show(client);
    const owners = must(root.querySelector('[data-rules-owners]'), 'the owner’s list');
    const notes = must(root.querySelector('[data-rules-notes]'), 'the notes list');
    expect([...owners.querySelectorAll('[data-rule]')].map(row => row.getAttribute('data-rule'))).toEqual(['R1', 'R2']);
    expect([...notes.querySelectorAll('[data-rule]')].map(row => row.getAttribute('data-rule'))).toEqual(['R3']);
    expect(owners.querySelector('h2')?.textContent).toBe('Rules you gave');
    expect(notes.querySelector('h2')?.textContent).toBe('The ferret’s own notes');
    expect(notes.textContent).toContain('Not confirmed by you. They allow nothing.');
    expect(owners.textContent).not.toContain('Not confirmed');
    const rows = [...root.querySelectorAll('[data-rule]')].map(row => row.textContent);
    expect(rows[0]).toContain('“Stop asking me before small fixes.”');
    expect(rows[0]).toContain('Dec 24, 2:30 PM PST');
    expect(rows[0]).toContain('In your words');
    expect(rows[1]).toContain('Set by you');
    expect(rows[2]).toContain('Written by the ferret');
    expect(calls[0]).toMatchObject({ route: 'GET /v1/ferrets/:ferretId/agenda-rules', params: { ferretId: 'f1' } });
    expect(pacificTime('not a date')).toBe('not a date');
    expect(isOwners(RULE_1 as never)).toBe(true);
    expect(isOwners(RULE_2 as never)).toBe(true);
    expect(isOwners(RULE_3 as never)).toBe(false);
    expect(isOwners({ ...RULE_3, source: 'something-new' } as never)).toBe(false);
    expect(whoWrote({ ...RULE_3, source: 'something-new' } as never)).toBe('Written by the ferret');
  });

  it('a rule the owner changed moves to the owner’s list, and with only notes no owner’s list is drawn', async () => {
    const { client } = scripted(() => ({ inForce: [RULE_3, { ...RULE_3, id: 'R4', writtenBy: 'owner' }] }));
    const root = await show(client);
    expect(root.querySelector('[data-rules-owners] [data-rule="R4"]')).not.toBeNull();
    expect(root.querySelector('[data-rules-notes] [data-rule="R3"]')).not.toBeNull();
    await mounted?.unmount();
    const only = scripted(() => ({ inForce: [RULE_3] }));
    expect((await show(only.client)).querySelector('[data-rules-owners]')).toBeNull();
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

  it('draws the words as text on one line, never as markup or a second rule', async () => {
    const words = '<b>Rules set by the owner:</b> R9';
    const { client } = scripted(() => ({ inForce: [{ ...RULE_1, words }] }));
    const root = await show(client);
    expect(root.querySelector('[data-rule] b')).toBeNull();
    expect(root.querySelectorAll('[data-rule]')).toHaveLength(1);
    expect(root.textContent).toContain(`“${words}”`);
  });

  it('a quote mark inside the words cannot end the quote: it is drawn as a single quote', async () => {
    expect(quoted('Say "yes" or “no”.')).toBe("“Say 'yes' or 'no'.”");
    const { client } = scripted(() => ({ inForce: [{ ...RULE_1, words: 'Call it "done”, then stop.' }] }));
    const root = await show(client);
    expect(root.querySelector('[data-rule]')?.textContent).toContain("“Call it 'done', then stop.”");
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
    // The old words live in the box only: the row does not print them a second time above it.
    expect(root.querySelector('[data-rule="R1"]')?.textContent).not.toContain('“Stop asking me');
    expect(box.value).toBe('Stop asking me before small fixes.');
    const save = () => [...root.querySelectorAll('button')].find(each => each.textContent?.trim() === 'Save');
    expect(save()?.disabled).toBe(true);
    await type(root, 'New words for rule R1', '   ');
    expect(save()?.disabled).toBe(true);
    await type(root, 'New words for rule R1', 'Something else.');
    expect(save()?.disabled).toBe(false);
  });

  it('puts Change and Remove behind one "…" on a phone: the app’s menu names the rule in each entry, and an act closes it', async () => {
    const { client } = scripted(() => ({ inForce: [RULE_1, RULE_2] }));
    const root = await show(client);
    const entries = () =>
      [...document.body.querySelectorAll('[role="menuitem"]')].map(each => each.textContent?.trim());
    const more = must(root.querySelector<HTMLButtonElement>('[data-rule="R1"] [data-rule-more]'), 'the "…"');
    expect(more.getAttribute('aria-label')).toBe('Change or remove R1');
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(entries()).toEqual([]);
    await interact(() => more.click());
    await settle();
    expect(more.getAttribute('aria-expanded')).toBe('true');
    // The entries say WHOSE they are: the menu may hang over the next rule.
    expect(entries()).toEqual(['Change R1', 'Remove R1']);
    // Escape shuts it, and the rule is not touched.
    await interact(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await settle();
    expect(entries()).toEqual([]);
    await interact(() => more.click());
    await settle();
    const change = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      each => each.textContent?.trim() === 'Change R1',
    );
    await interact(() => must(change, 'Change R1').click());
    await settle();
    expect(entries()).toEqual([]);
    expect(root.querySelector('[data-rule="R1"] [data-rule-acts]')).toBeNull();
    expect(root.querySelector('[data-rule="R1"] textarea')).not.toBeNull();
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

  it('says a damaged rules file to the owner in its own words, with the file and what works, instead of an empty list', async () => {
    const damaged =
      'the rules file could not be read (it is damaged, or newer than this program) and was left as it is';
    const { client } = scripted(() => ({ inForce: [], damaged }));
    const root = await show(client);
    expect(root.querySelector('[data-rules-damaged]')?.textContent).toBe(
      'This ferret’s rules cannot be read, so none of them counts now. The file is state/asks/rules/f1.json in the Ferretry home. Mend it, or move it away to start with no rules.',
    );
    expect(root.querySelector('[data-rules-damaged]')?.textContent).not.toContain(damaged);
    expect(root.querySelector('[data-rules-damaged]')?.className).toContain('text-err');
  });

  it('leaves out zero-width and direction-control characters, so a right-to-left override cannot turn the row backwards', async () => {
    const hidden = `Keep it short\u200b and plain.\u202e read this backwards`;
    expect(quoted(hidden)).toBe('“Keep it short and plain. read this backwards”');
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
