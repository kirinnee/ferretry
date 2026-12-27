import { afterEach, describe, expect, test } from 'bun:test';
import { interact, type Mounted, mount, must } from '@ferretry/app/testing';
import type { PluginFacts, PluginFactsView } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AddedGroup, REMOVE_WORDS } from '../../app/views/added-by-you.tsx';
import { ListNotice } from '../../app/views/list-notice.tsx';

const facts = (id: string, over: Partial<PluginFacts> = {}): PluginFacts => ({
  id,
  version: '1.2.0',
  added: true,
  state: 'running',
  sourceWords: 'Its screens run from the daemon, in a sealed frame.',
  hooksUnshown: [],
  ...over,
});
const view = (plugins: readonly PluginFacts[], over: Partial<PluginFactsView> = {}): PluginFactsView => ({
  status: 'ready',
  plugins,
  ...over,
});

interface Call {
  readonly key: string;
  readonly id: string | undefined;
}
const clientOf = (answers: Readonly<Record<string, unknown>> = {}) => {
  const calls: Call[] = [];
  const client = {
    call: async (key: string, options?: { params?: { id?: string } }) => {
      calls.push({ key, id: options?.params?.id });
      const answer = answers[key];
      if (answer instanceof Error) throw answer;
      return answer;
    },
  } as unknown as PluginClient;
  return { client, calls };
};
const none = () => null;

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});
const press = async (root: ParentNode, label: string): Promise<void> => {
  const button = [...root.querySelectorAll('button')].find(entry => entry.textContent?.trim() === label);
  await interact(() => must(button, `the ${label} button`).click());
  await interact(async () => {
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  });
};

describe('Added by you', () => {
  test('is not drawn at all when nothing was added, and says it is reading while the list is not read yet', () => {
    const { client } = clientOf();
    const draw = (v: PluginFactsView) =>
      renderToStaticMarkup(createElement(AddedGroup, { view: v, asks: new Map(), client, rowSlot: none }));
    expect(draw(view([facts('board', { added: false })]))).toBe('');
    expect(draw({ status: 'refused', why: 'bad signature', plugins: [] })).toBe('');
    // Not read yet is NOT "none added": the group says so.
    const reading = draw({ status: 'unread', plugins: [] });
    expect(reading).toContain('Reading this machine');
    expect(reading).not.toContain('Added by you');
  });

  test('a waiting plugin with no ask known says Waiting for your yes once, not twice', async () => {
    const { client } = clientOf();
    mounted = await mount(
      createElement(AddedGroup, {
        view: view([facts('draft', { state: 'pending-approval' })]),
        asks: new Map(),
        client,
        rowSlot: none,
      }),
    );
    expect(mounted.container.textContent?.match(/Waiting for your yes/gu)).toHaveLength(1);
  });

  test('lists each added plugin by name with its state in words, and no switch', () => {
    const { client } = clientOf();
    const markup = renderToStaticMarkup(
      createElement(AddedGroup, {
        view: view([
          facts('hello'),
          facts('draft', { state: 'pending-approval', reason: 'a new version waits for you' }),
          facts('crashy', { state: 'parked', reason: 'crashed 3 times in 10 minutes' }),
          facts('slow', { state: 'stopped', reason: 'its folder is unreadable' }),
          facts('shy', { screenProblem: 'Update the app.' }),
          facts('board', { added: false }),
        ]),
        asks: new Map(),
        client,
        rowSlot: none,
      }),
    );
    expect(markup).toContain('Added by you');
    for (const id of ['hello', 'draft', 'crashy', 'slow', 'shy']) expect(markup).toContain(`data-added-plugin="${id}"`);
    expect(markup).not.toContain('data-added-plugin="board"');
    expect(markup).toContain('Waiting for your yes');
    expect(markup).toContain('Parked: crashed 3 times in 10 minutes');
    expect(markup).toContain('Stopped: its folder is unreadable');
    expect(markup).toContain('Screen not shown: Update the app.');
    // A plugin that runs says nothing about its state, and none has a switch: the machine switches only built-in ones.
    const hello = markup.slice(
      markup.indexOf('data-added-plugin="hello"'),
      markup.indexOf('data-added-plugin="draft"'),
    );
    expect(hello).not.toContain('data-added-state');
    expect(markup).not.toContain('role="switch"');
    // Every added plugin has initials, never an icon of ours: none can look like Vault or Warden.
    expect(markup).not.toContain('data-plugin-sign="icon"');
    expect(markup.match(/data-plugin-sign="initials"/gu)).toHaveLength(5);
  });

  test('a waiting plugin leads to the ask that exists today, and offers no second way to say yes', async () => {
    const { client, calls } = clientOf();
    mounted = await mount(
      createElement(AddedGroup, {
        view: view([facts('draft', { state: 'pending-approval' })]),
        asks: new Map([['draft', 'A12']]),
        client,
        rowSlot: none,
      }),
    );
    const waiting = must(mounted.container.querySelector('[data-added-pending]'), 'the waiting line');
    expect(waiting.textContent).toContain('A12');
    expect(mounted.container.textContent?.match(/Waiting for your yes/gu)).toHaveLength(1);
    expect(
      [...mounted.container.querySelectorAll('button')].some(button => /approve|yes/iu.test(button.textContent ?? '')),
    ).toBe(false);
    expect(calls.some(call => call.key.includes('approve'))).toBe(false);
  });

  test('Details shows the version, where its screens run from, the reason and what it asks for that nothing draws, and the registry\u2019s part', async () => {
    const { client } = clientOf();
    mounted = await mount(
      createElement(AddedGroup, {
        view: view([facts('hello', { reason: 'ok since 9 AM', hooksUnshown: ['menu rows on task'] })]),
        asks: new Map(),
        client,
        rowSlot: id => createElement('button', { type: 'button', 'data-plugin-action': id }, 'Add to registry'),
      }),
    );
    expect(mounted.container.querySelector('[data-added-details]')).toBeNull();
    await press(mounted.container, 'Details');
    const details = must(mounted.container.querySelector('[data-added-details="hello"]'), 'the details');
    expect(details.textContent).toContain('Version 1.2.0');
    expect(details.textContent).toContain('sealed frame');
    expect(details.textContent).toContain('ok since 9 AM');
    expect(details.textContent).toContain('It also asks for menu rows on task: not shown anywhere yet.');
    expect(details.querySelector('[data-plugin-action="hello"]')).not.toBeNull();
  });

  test('Logs reads the plugin\u2019s own lines, and says so when it has written nothing', async () => {
    const answered = clientOf({ 'GET /v1/plugins/added/:id/logs': { id: 'hello', lines: ['started', 'ready'] } });
    mounted = await mount(
      createElement(AddedGroup, {
        view: view([facts('hello')]),
        asks: new Map(),
        client: answered.client,
        rowSlot: none,
      }),
    );
    await press(mounted.container, 'Details');
    await press(mounted.container, 'Logs');
    expect(must(mounted.container.querySelector('[data-added-logs]'), 'the logs').textContent).toBe('started\nready');
    expect(answered.calls).toEqual([{ key: 'GET /v1/plugins/added/:id/logs', id: 'hello' }]);
    await mounted.unmount();
    const quiet = clientOf({ 'GET /v1/plugins/added/:id/logs': { id: 'hello', lines: [] } });
    mounted = await mount(
      createElement(AddedGroup, { view: view([facts('hello')]), asks: new Map(), client: quiet.client, rowSlot: none }),
    );
    await press(mounted.container, 'Details');
    await press(mounted.container, 'Logs');
    expect(must(mounted.container.querySelector('[data-added-logs]'), 'the logs').textContent).toBe(
      'hello has written nothing.',
    );
  });

  test('Remove asks first, says what is deleted, removes nothing until the yes, and Cancel leaves it', async () => {
    const { client, calls } = clientOf({ 'DELETE /v1/plugins/added/:id': {} });
    mounted = await mount(
      createElement(AddedGroup, { view: view([facts('hello')]), asks: new Map(), client, rowSlot: none }),
    );
    await press(mounted.container, 'Details');
    await press(mounted.container, 'Remove');
    const question = must(mounted.container.querySelector('[data-added-remove]'), 'the question');
    expect(question.textContent).toContain('Remove hello?');
    // What the act really does (`fy plugin rm`): it stops, its approval is forgotten, its folder is deleted.
    expect(question.textContent).toContain(REMOVE_WORDS);
    expect(REMOVE_WORDS).toContain('folder is deleted');
    expect(REMOVE_WORDS).toContain('approval is forgotten');
    expect(calls).toEqual([]);
    await press(mounted.container, 'Cancel');
    expect(mounted.container.querySelector('[data-added-remove]')).toBeNull();
    expect(calls).toEqual([]);
    await press(mounted.container, 'Remove');
    await press(mounted.container, 'Remove hello');
    expect(calls).toEqual([{ key: 'DELETE /v1/plugins/added/:id', id: 'hello' }]);
    expect(mounted.container.textContent).toContain('Removed');
  });

  test('a refused Logs press says why and changes nothing', async () => {
    const { client } = clientOf({ 'GET /v1/plugins/added/:id/logs': new Error('this device may not read logs') });
    mounted = await mount(
      createElement(AddedGroup, { view: view([facts('hello')]), asks: new Map(), client, rowSlot: none }),
    );
    await press(mounted.container, 'Details');
    await press(mounted.container, 'Logs');
    expect(must(mounted.container.querySelector('[role="alert"]'), 'the problem').textContent).toBe(
      'this device may not read logs',
    );
    expect(mounted.container.querySelector('[data-added-logs]')).toBeNull();
    expect(mounted.container.querySelector('[data-added-plugin="hello"]')).not.toBeNull();
  });

  test('a refused Remove says why and the plugin stays', async () => {
    const { client } = clientOf({ 'DELETE /v1/plugins/added/:id': new Error('the passkey was not given') });
    mounted = await mount(
      createElement(AddedGroup, { view: view([facts('hello')]), asks: new Map(), client, rowSlot: none }),
    );
    await press(mounted.container, 'Details');
    await press(mounted.container, 'Remove');
    await press(mounted.container, 'Remove hello');
    expect(must(mounted.container.querySelector('[role="alert"]'), 'the problem').textContent).toBe(
      'the passkey was not given',
    );
    expect(mounted.container.querySelector('[data-added-plugin="hello"]')).not.toBeNull();
  });
});

describe('the notice at the top of the Plugins page', () => {
  const draw = (v: PluginFactsView) => renderToStaticMarkup(createElement(ListNotice, { view: v }));

  test('a list that was not trusted is an alarm that names why', () => {
    const markup = draw({ status: 'refused', why: 'the signature does not match', plugins: [] });
    expect(markup).toContain('role="alert"');
    expect(markup).toContain('nothing it serves runs here: the signature does not match');
  });

  test('an old list is one quiet line, no alarm', () => {
    const markup = draw(view([], { why: 'the machine did not answer' }));
    expect(markup).toContain('Showing the last list this app read (the machine did not answer).');
    expect(markup).not.toContain('role="alert"');
  });

  test('a parked plugin is said at the top too, never only inside its details', () => {
    expect(draw(view([facts('crashy', { state: 'parked' })]))).toContain('Parked: crashy');
  });

  test('an old list and a parked plugin can both be true at once: both are said', () => {
    const markup = draw(view([facts('crashy', { state: 'parked' })], { why: 'the machine did not answer' }));
    expect(markup).toContain('Showing the last list this app read (the machine did not answer).');
    expect(markup).toContain('Parked: crashy');
  });

  test('a fine list says nothing', () => {
    expect(draw(view([facts('hello')]))).toBe('');
    expect(draw({ status: 'unread', plugins: [] })).toBe('');
  });
});
