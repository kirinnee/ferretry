import { afterEach, describe, expect, test } from 'bun:test';
import { ensureDom, mount, type Mounted, noteClientDaemon, ShellContext } from '@ferretry/app/testing';
import { heldAskKey } from '../../../contract/ask-keys.ts';
import { MAX_HOLD_WORDS } from '../../../app/lib/hold-request.ts';
import { loopsAskRenderer } from '../../../app/features/ask-cards/renderer.tsx';
import { dropBoxes, fakeClient, flush, heldTask, HOLD, inBox, press, refused } from './ask-cards-rig.ts';

ensureDom();
let mounted: Mounted | null = null;
afterEach(async () => {
  dropBoxes();
  await mounted?.unmount();
  mounted = null;
});

const TASK = 'GET /v1/board/tasks/:taskId';
const HOLD_ROUTE = 'POST /v1/board/tasks/:taskId/hold';

/** Lets go of the card on the page, so the next draw starts clean (a row that draws twice). */
const reset = async (): Promise<void> => {
  await mounted?.unmount();
  mounted = null;
};

const draw = async (client: ReturnType<typeof fakeClient>['client'], raiseKey = heldAskKey('F12', 1, 3)) => {
  const Card = loopsAskRenderer(client);
  mounted = await mount(
    <Card value={{ raiseKey, subject: 'A loop stopped', ask: 'A6', daemon: 'machine', ferret: 'f1' }} />,
  );
  await flush();
  return mounted.container;
};

describe('the stopped-loop card of ask:loops', () => {
  test('reads the task live and shows why it stopped, the round, and how to read it', async () => {
    const { client, sent } = fakeClient({ [TASK]: () => ({ task: heldTask() }) });
    const root = await draw(client);
    expect(sent(TASK)[0]?.init?.params).toEqual({ taskId: 'F12' });
    const text = root.textContent ?? '';
    for (const part of ['after round 3', 'three rounds ended with the same open finding', 'fy round show F12'])
      expect(text).toContain(part);
  });

  test('offers exactly three choices and no Split', async () => {
    const { client } = fakeClient({ [TASK]: () => ({ task: heldTask() }) });
    const root = await draw(client);
    const choices = [...root.querySelectorAll('[data-held-choice]')].map(node => node.getAttribute('data-held-choice'));
    expect(choices).toEqual(['more-rounds', 'new-spec', 'drop']);
    expect(root.textContent).not.toMatch(/split/iu);
  });

  test('while loops are off it says so in place of More rounds and of the way to read them; New spec and Drop it stay', async () => {
    const said = async (listed: readonly string[]) => {
      const { client } = fakeClient({ [TASK]: () => ({ task: heldTask() }) });
      noteClientDaemon(client, 'machine');
      const Card = loopsAskRenderer(client);
      const runtime = {
        surfaces: [{ id: 'loops' }, { id: 'rounds' }],
        listedSurfaces: () => listed.map(id => ({ id })),
        subscribe: () => () => undefined,
      };
      mounted = await mount(
        <ShellContext.Provider value={{ runtime } as never}>
          <Card value={{ raiseKey: heldAskKey('F12', 1, 3), subject: 'A loop stopped', ask: 'A6' }} />
        </ShellContext.Provider>,
      );
      await flush();
      const root = mounted.container;
      const seen = {
        choices: [...root.querySelectorAll('[data-held-choice]')].map(node => node.getAttribute('data-held-choice')),
        meanings: root.querySelectorAll('.fy-ask-card__meanings li').length,
        off: root.querySelector('[data-loops-off]')?.textContent?.trim(),
        way: (root.textContent ?? '').includes('fy round show'),
      };
      await mounted.unmount();
      mounted = null;
      return seen;
    };
    expect(await said(['loops'])).toEqual({
      choices: ['new-spec', 'drop'],
      meanings: 2,
      off: 'Loops are off, so no more rounds can run. Turn them on in Settings, Plugins.',
      way: false,
    });
    expect(await said(['loops', 'rounds'])).toEqual({
      choices: ['more-rounds', 'new-spec', 'drop'],
      meanings: 3,
      off: undefined,
      way: true,
    });
  });

  test('More rounds and New spec each call the hold route with the hold key, the choice and his words', async () => {
    for (const [choice, label] of [
      ['more-rounds', 'More rounds'],
      ['new-spec', 'New spec'],
    ] as const) {
      const { client, sent } = fakeClient({ [TASK]: () => ({ task: heldTask() }), [HOLD_ROUTE]: () => ({}) });
      const root = await draw(client);
      expect(root.querySelector(`[data-held-choice="${choice}"]`)?.textContent).toContain(label);
      const box = inBox('  keep the pine ledger test  ');
      await press(root, `[data-held-choice="${choice}"]`);
      expect(sent(HOLD_ROUTE).map(call => call.init)).toEqual([
        { params: { taskId: 'F12' }, body: { ask: HOLD, choice, words: 'keep the pine ledger test' } },
      ]);
      // The machine said yes: the words left the box with the choice.
      expect(box.draft()).toBe('');
      expect(root.querySelector('[data-answered]')?.getAttribute('data-answered')).toBe(choice);
      await mounted?.unmount();
      mounted = null;
    }
  });

  test('after New spec the card says who writes it: its owner, with the real command; a lead that only holds the task is not the writer', async () => {
    const { client } = fakeClient({ [TASK]: () => ({ task: heldTask() }), [HOLD_ROUTE]: () => ({}) });
    const root = await draw(client);
    await press(root, '[data-held-choice="new-spec"]');
    const text = root.querySelector('[data-answered="new-spec"]')?.textContent ?? '';
    expect(text).toContain('Its owner writes it');
    expect(text).toContain('fy task supersede F12 --words "<what changed>"');
    expect(text).not.toContain('the lead writes the new spec');
  });

  test('a parked task whose stop is over keeps the instruction, with no live buttons', async () => {
    const { client } = fakeClient({ [TASK]: () => ({ task: heldTask(null, 'parked') }), [HOLD_ROUTE]: () => ({}) });
    const root = await draw(client);
    expect(root.querySelector('[data-new-spec]')?.textContent).toContain('fy task supersede F12');
    expect(root.querySelector('[data-held-choice]')).toBeNull();
  });

  test('sends no words key when the field is empty', async () => {
    const { client, sent } = fakeClient({ [TASK]: () => ({ task: heldTask() }), [HOLD_ROUTE]: () => ({}) });
    const root = await draw(client);
    await press(root, '[data-held-choice="more-rounds"]');
    expect(sent(HOLD_ROUTE)[0]?.init?.body).toEqual({ ask: HOLD, choice: 'more-rounds' });
  });

  test('the card has no field and no Send of its own: it says before the press that the message box goes with the choice', async () => {
    const { client } = fakeClient({ [TASK]: () => ({ task: heldTask() }) });
    const root = await draw(client);
    expect(root.querySelector('textarea')).toBeNull();
    expect(root.querySelector('[data-held-box]')?.getAttribute('data-held-box')).toBe('none');
    expect(root.querySelector('[data-held-box]')?.textContent).toBe(
      'No message box is open here, so a choice goes without words.',
    );
    inBox('');
    await reset();
    const again = await draw(client);
    expect(again.querySelector('[data-held-box="empty"]')?.textContent).toBe(
      'Words you type in the message box go with your choice.',
    );
    dropBoxes();
    inBox('go on, but keep the pine tests');
    await reset();
    const filled = await draw(client);
    expect(filled.querySelector('[data-held-box="words"]')?.textContent).toBe(
      'The words in the message box go with your choice.',
    );
  });

  test('a file or a place in the box cannot go with a choice: said before the press, nothing is sent, nothing leaves the box', async () => {
    const { client, sent } = fakeClient({ [TASK]: () => ({ task: heldTask() }), [HOLD_ROUTE]: () => ({}) });
    const box = inBox('see the attached ledger', { holdsMore: () => true });
    const root = await draw(client);
    expect(root.querySelector('[data-held-box="held"]')?.textContent).toContain('takes no file and no place');
    await press(root, '[data-held-choice="more-rounds"]');
    expect(sent(HOLD_ROUTE).length).toBe(0);
    expect(box.draft()).toBe('see the attached ledger');
    // Said once, not twice: the refusal of the press is the same sentence that already stands there.
    expect((root.textContent ?? '').split('takes no file and no place').length).toBe(2);
  });

  test('words too long for a choice, or a box out of sight: said before the press, never cut, never sent', async () => {
    const { client, sent } = fakeClient({ [TASK]: () => ({ task: heldTask() }), [HOLD_ROUTE]: () => ({}) });
    const long = 'x'.repeat(MAX_HOLD_WORDS + 7);
    const box = inBox(long);
    const root = await draw(client);
    expect(root.querySelector('[data-held-box="held"]')?.textContent).toContain('7 characters too long');
    await press(root, '[data-held-choice="new-spec"]');
    expect(sent(HOLD_ROUTE).length).toBe(0);
    expect(box.draft()).toBe(long);
    dropBoxes();
    inBox('words', { unseen: () => 'The box is under the chat. Open it first.' });
    await reset();
    const unseen = await draw(client);
    expect(unseen.querySelector('[data-held-box="held"]')?.textContent).toBe(
      'The box is under the chat. Open it first.',
    );
    await press(unseen, '[data-held-choice="new-spec"]');
    expect(sent(HOLD_ROUTE).length).toBe(0);
  });

  test('words typed after the card was drawn still go: the box is read again at the press, and a change meanwhile stays', async () => {
    const { client, sent } = fakeClient({ [TASK]: () => ({ task: heldTask() }), [HOLD_ROUTE]: () => ({}) });
    const root = await draw(client);
    const box = inBox('typed after the card came');
    await press(root, '[data-held-choice="more-rounds"]');
    expect(sent(HOLD_ROUTE)[0]?.init?.body).toEqual({
      ask: HOLD,
      choice: 'more-rounds',
      words: 'typed after the card came',
    });
    expect(box.draft()).toBe('');
  });

  test('Drop it needs a second tap: the first sends nothing and asks, Keep it backs out', async () => {
    const { client, sent } = fakeClient({ [TASK]: () => ({ task: heldTask() }), [HOLD_ROUTE]: () => ({}) });
    const root = await draw(client);
    await press(root, '[data-held-choice="drop"]');
    expect(sent(HOLD_ROUTE).length).toBe(0);
    expect(root.querySelector('[data-confirm-drop]')).not.toBeNull();
    await press(root, '[data-confirm-drop] [data-held-choice="drop-confirm"]');
    expect(sent(HOLD_ROUTE).map(call => call.init?.body)).toEqual([{ ask: HOLD, choice: 'drop' }]);
  });

  test('backing out of Drop it sends nothing and shows the three choices again', async () => {
    const { client, sent } = fakeClient({ [TASK]: () => ({ task: heldTask() }), [HOLD_ROUTE]: () => ({}) });
    const root = await draw(client);
    await press(root, '[data-held-choice="drop"]');
    const keep = [...root.querySelectorAll('[data-confirm-drop] button')].find(node => node.textContent === 'Keep it');
    await press(keep?.parentElement ?? root, 'button:last-child');
    expect(sent(HOLD_ROUTE).length).toBe(0);
    expect(root.querySelectorAll('[data-held-choice]').length).toBe(3);
  });

  test('a 409 is shown with its reason, the task is read again, and his words stay in the field', async () => {
    const { client, sent } = fakeClient({
      [TASK]: () => ({ task: heldTask() }),
      [HOLD_ROUTE]: () => {
        throw refused(409, 'two open waits must be settled first');
      },
    });
    const root = await draw(client);
    const box = inBox('please try once more');
    await press(root, '[data-held-choice="more-rounds"]');
    expect(root.querySelector('[data-refused]')?.textContent).toContain('two open waits must be settled first');
    expect(sent(TASK).length).toBe(2);
    expect(box.draft()).toBe('please try once more');
    expect(root.querySelectorAll('[data-held-choice]').length).toBe(3);
  });

  test('his words survive a refusal followed by a read that fails, and show on the unreadable card', async () => {
    const { client } = fakeClient({
      [TASK]: (_init, n) => {
        if (n === 1) return { task: heldTask() };
        throw refused(500, 'the board is busy');
      },
      [HOLD_ROUTE]: () => {
        throw refused(409, 'two open waits must be settled first');
      },
    });
    const root = await draw(client);
    inBox('please try once more');
    await press(root, '[data-held-choice="more-rounds"]');
    const card = root.querySelector('[data-held-state="unreadable"]');
    expect(card).not.toBeNull();
    expect(card?.querySelector('[data-kept-words]')?.textContent).toContain(
      'Your words, not sent: please try once more',
    );
  });

  test('a write that went through followed by a read that fails says Sent, and keeps his words as sent', async () => {
    const { client } = fakeClient({
      [TASK]: (_init, n) => {
        if (n === 1) return { task: heldTask() };
        throw refused(500, 'the board is busy');
      },
      [HOLD_ROUTE]: () => ({}),
    });
    const root = await draw(client);
    inBox('go again with the maple notes');
    await press(root, '[data-held-choice="more-rounds"]');
    const card = root.querySelector('[data-held-state="unreadable"]');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain('Sent. We could not read the task again to show the result.');
    expect(card?.querySelector('[data-kept-words]')?.textContent).toContain(
      'Your words (sent): go again with the maple notes',
    );
    expect(card?.textContent).not.toContain('not sent');
    expect(card?.textContent).not.toContain('We do not know');
  });

  test('a refused write followed by a read that fails says Not sent and keeps his words', async () => {
    const { client } = fakeClient({
      [TASK]: (_init, n) => {
        if (n === 1) return { task: heldTask() };
        throw refused(500, 'the board is busy');
      },
      [HOLD_ROUTE]: () => {
        throw refused(409, 'two open waits must be settled first');
      },
    });
    const root = await draw(client);
    inBox('try the cedar plan');
    await press(root, '[data-held-choice="new-spec"]');
    const card = root.querySelector('[data-held-state="unreadable"]');
    expect(card?.textContent).toContain('Not sent.');
    expect(card?.textContent).toContain('two open waits must be settled first');
    expect(card?.textContent).not.toContain('Sent. We could not');
    expect(card?.querySelector('[data-kept-words]')?.textContent).toContain('Your words, not sent: try the cedar plan');
  });

  test('a write with no answer then a failed read says we do not know, keeps his words, and Read again shows the card', async () => {
    let reads = 0;
    const { client, sent } = fakeClient({
      [TASK]: () => {
        reads += 1;
        if (reads === 2 || reads === 3) throw refused(500, 'the board is busy');
        return { task: heldTask() };
      },
      [HOLD_ROUTE]: () => {
        throw new Error('network down');
      },
    });
    const root = await draw(client);
    const box = inBox('plant the fern idea');
    await press(root, '[data-held-choice="more-rounds"]');
    const card = root.querySelector('[data-held-state="unreadable"]');
    expect(card?.textContent).toContain('We do not know if this arrived.');
    expect(card?.textContent).not.toContain('Sent. We could not');
    expect(card?.querySelector('[data-kept-words]')?.textContent).toContain('plant the fern idea');
    expect(card?.querySelector('[data-kept-words]')?.textContent).not.toContain('not sent');
    // Read 2 failed (after the press); the first Read again is read 3 and fails too, the next one answers.
    await press(root, '[data-held-read-again]');
    expect(sent(TASK).length).toBe(3);
    expect(root.querySelector('[data-held-state="unreadable"]')).not.toBeNull();
    await press(root, '[data-held-read-again]');
    expect(sent(TASK).length).toBe(4);
    expect(root.querySelector('[data-held-state="waiting"]')).not.toBeNull();
    expect(root.textContent).toContain('We do not know if this arrived.');
    expect(box.draft()).toBe('plant the fern idea');
  });

  test('a task that ended with the hold still on it shows the stop is over and no buttons, a parked or stalled one still asks', async () => {
    for (const stage of ['dropped', 'superseded', 'failed']) {
      const { client } = fakeClient({ [TASK]: () => ({ task: heldTask({ ask: HOLD }, stage) }) });
      const root = await draw(client);
      expect(root.textContent).toContain(`This stop is over: the task is ${stage}.`);
      expect(root.textContent).not.toContain('Why it stopped');
      expect(root.querySelector('button')).toBeNull();
      expect(root.querySelector('[data-held-choice]')).toBeNull();
      await mounted?.unmount();
      mounted = null;
    }
    for (const stage of ['parked', 'stalled']) {
      const { client } = fakeClient({ [TASK]: () => ({ task: heldTask({ ask: HOLD }, stage) }) });
      const root = await draw(client);
      expect(root.textContent).toContain('Why it stopped');
      expect(root.querySelectorAll('[data-held-choice]').length).toBe(3);
      await mounted?.unmount();
      mounted = null;
    }
  });

  test('the task title is marked as written by its author', async () => {
    const { client } = fakeClient({ [TASK]: () => ({ task: heldTask() }) });
    const root = await draw(client);
    expect(root.querySelector('[data-task-title]')?.textContent).toContain(
      'Task title (written by its author): Sort the pine ledger',
    );
  });

  test('when the hold moved under him the card says already answered, with no buttons, and keeps what he typed', async () => {
    const { client } = fakeClient({
      [TASK]: (_init, n) => ({ task: heldTask(n === 1 ? { ask: HOLD } : null) }),
      [HOLD_ROUTE]: () => {
        throw refused(409, 'already answered');
      },
    });
    const root = await draw(client);
    inBox('my reasons in my words');
    await press(root, '[data-held-choice]');
    expect(root.textContent).toContain('Already answered');
    expect(root.textContent).toContain('already answered');
    expect(root.querySelector('button')).toBeNull();
    expect(root.querySelector('[data-kept-words]')?.textContent).toContain('my reasons in my words');
  });

  test('a hold that differs from the item, or none, shows already answered and no buttons', async () => {
    for (const hold of [{ ask: 'loops.trip:F12:g1:4' }, null]) {
      const { client } = fakeClient({ [TASK]: () => ({ task: heldTask(hold) }) });
      const root = await draw(client);
      expect(root.textContent).toContain('Already answered');
      expect(root.querySelector('button')).toBeNull();
      await mounted?.unmount();
      mounted = null;
    }
  });

  test('a read that fails says so and shows the commands to type', async () => {
    const { client } = fakeClient({
      [TASK]: () => {
        throw refused(500, 'the board is busy');
      },
    });
    const root = await draw(client);
    const card = root.querySelector('[data-held-state="unreadable"]');
    expect(card?.textContent).toContain('could not be read');
    expect(card?.textContent).toContain('the board is busy');
    expect(card?.textContent).toContain('fy round show F12');
    expect(card?.textContent).toContain('fy task stage F12 work');
    expect(root.querySelector('button')).toBeNull();
  });
});
