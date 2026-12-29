import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { ensureDom } from '@ferretry/app/testing';
import type { ContinuePick } from '@ferretry/core-ferrets/contract';
import ferretsApp from '../../../../app/index.ts';
import { startAttemptFor } from '../../../../app/features/new-ferret/new-ferret-draft.ts';
import {
  dropForm,
  forgetForms,
  keepForm,
  type KeptForm,
  keptForm,
} from '../../../../app/features/new-ferret/new-ferret-kept.ts';
import { openForm } from '../../../../app/features/new-ferret/use-kept-form.ts';
import { scripted, type Call } from '../support/client.ts';
import { run, runAsync } from '../support/react.ts';
import { type Harness, page, type PageOptions } from './page-support.tsx';

const HERE = 'daemon/a';
const KEY = `fy:ferrets:new-ferret:${HERE}`;

/** Every hash the page asked for: it is made on another thread, so no number of turns of this one says when it is there. */
let hashing: Promise<unknown>[] = [];
let restoreHash = (): void => undefined;
beforeEach(() => {
  ensureDom();
  localStorage.clear();
  hashing = [];
  const { subtle } = globalThis.crypto;
  const real = subtle.digest.bind(subtle);
  const spy = spyOn(subtle, 'digest').mockImplementation((...asked: Parameters<typeof real>) => {
    const hash = real(...asked);
    hashing.push(hash);
    return hash;
  });
  restoreHash = () => spy.mockRestore();
});
afterEach(() => {
  restoreHash();
  localStorage.clear();
});

const box = (h: Harness, field: string) => {
  const found = h.view.root.findAll(
    node => typeof node.type === 'string' && node.props.id === `fy-new-ferret-${field}`,
  )[0];
  if (found === undefined) throw new Error(`no ${field} box`);
  return found;
};
const type = (h: Harness, field: string, value: string): void =>
  run(() => box(h, field).props.onChange({ target: { value } }));
const shown = (h: Harness, field: string): string => box(h, field).props.value as string;
const startButton = (h: Harness) =>
  h.view.root.findAll(node => node.type === 'button' && /^Start(?:ing…| ferret)$/u.test(node.children.join('')))[0];
const start = async (h: Harness): Promise<void> => await runAsync(async () => await startButton(h)?.props.onClick());
const marked = (h: Harness, mark: string): number => h.view.root.findAllByProps({ [mark]: '' }).length;
const settle = async (): Promise<void> =>
  await runAsync(async () => {
    const turns = async (): Promise<void> => {
      for (let turn = 0; turn < 20; turn += 1) await new Promise(done => setImmediate(done));
    };
    await turns();
    await Promise.all(hashing);
    await turns();
  });

/** The page as the browser draws it again after a reload: the old one is gone with everything in memory. */
const reload = (h: Harness, options: PageOptions = {}): Harness => {
  h.view.unmount();
  return page({ ...options, reloaded: true, props: { entry: 'e1', ...options.props } });
};
/** The Mode picker of the page. */
const modeOf = (h: Harness) =>
  h.view.root.findAll(node => node.props.id === 'fy-new-ferret-mode' && Array.isArray(node.props.options))[0];
/** The page opened by a press: another place in the history, whatever its address is. */
const pressed = (h: Harness, props: PageOptions['props'] = {}): Harness =>
  reload(h, { props: { entry: 'e2', ...props } });
const typed = (options: PageOptions = {}): Harness => {
  const h = page({ ...options, props: { entry: 'e1', ...options.props } });
  type(h, 'prompt', 'Port the page');
  type(h, 'folder', '/work/garden');
  type(h, 'runtime', 'claude-a');
  return h;
};
const refused = (status = 400, code = 'folder') => Object.assign(new Error('that cannot start'), { status, code });
const lost = () => new TypeError('fetch failed');
const posts = (h: Harness): readonly Call[] => h.calls.filter(call => call.route === 'POST /v1/ferrets');
const requestOf = (call: Call | undefined): string | undefined => call?.headers?.['x-fy-request-id'];

const form = (id: string, prompt: string): KeptForm => ({ id, prompt, title: '', folder: '/w' });

describe('what is typed on New ferret', () => {
  it('stands there again after a reload, with everything chosen beside it; a page opened anew chooses anew', () => {
    const h = typed();
    type(h, 'model', 'opus');
    run(() => modeOf(h)?.props.onChange('interactive'));
    const again = reload(h);
    expect(shown(again, 'prompt')).toBe('Port the page');
    expect(shown(again, 'folder')).toBe('/work/garden');
    expect(shown(again, 'runtime')).toBe('claude-a');
    expect(shown(again, 'model')).toBe('opus');
    expect(modeOf(again)?.props.value).toBe('interactive');
    expect(posts(again)).toHaveLength(0);
    const anew = pressed(again);
    expect(shown(anew, 'prompt')).toBe('Port the page');
    expect(shown(anew, 'folder')).toBe('/work/garden');
    expect(shown(anew, 'runtime')).toBe('');
    expect(shown(anew, 'model')).toBe('');
    expect(modeOf(anew)?.props.value).toBe('auto');
  });

  it('stays filed where it was typed while a page opened by a link only fills its own fields in', () => {
    const linked = pressed(typed(), { initialAgent: 'claude-b' });
    run(() => linked.slot()?.onValueChange('claude-b'));
    expect(keptForm(HERE)?.chosen?.runtime).toBe('claude-a');
    expect(keptForm(HERE)?.link?.entry).toBe('e1');
  });

  it.each([
    ['the runtime', (h: Harness) => run(() => h.slot()?.onValueChange('claude-c')), 'runtime', 'claude-c'],
    ['the model', (h: Harness) => type(h, 'model', 'haiku'), 'model', 'haiku'],
    ['the folder', (h: Harness) => type(h, 'folder', '/work/pond'), 'folder', '/work/pond'],
  ])('stands with %s alone changed on a page a Launch button opened', (_what, change, field, value) => {
    const props = { initialAgent: 'claude-b' };
    const launched = pressed(typed(), props);
    run(() => launched.slot()?.onValueChange('claude-b'));
    change(launched);
    const again = reload(launched, { props: { entry: 'e2', ...props } });
    expect(shown(again, field)).toBe(value);
    expect(shown(again, 'prompt')).toBe('Port the page');
  });

  it('stands with a runtime picked after the one a Launch button named ran out in the open page', () => {
    const props = { initialAgent: 'claude-b' };
    const launched = pressed(typed(), props);
    run(() => launched.slot()?.onValueChange('claude-b'));
    run(() => launched.slot()?.onValueChange(''));
    // The page's own emptying, and the same one coming back, are no person's doing.
    run(() => launched.slot()?.onValueChange('claude-b'));
    expect(keptForm(HERE)?.link?.entry).toBe('e1');
    run(() => launched.slot()?.onValueChange(''));
    run(() => launched.slot()?.onValueChange('claude-c'));
    const again = reload(launched, { props: { entry: 'e2', ...props } });
    expect(shown(again, 'runtime')).toBe('claude-c');
  });

  it('keeps the chosen runtime while its login is spent, and names it as the person’s own pick', () => {
    const h = typed();
    // The picker empties a pick that cannot start.
    run(() => h.slot()?.onValueChange(''));
    const again = reload(h);
    expect(again.slot()).toMatchObject({ value: 'claude-a', preferred: 'claude-a' });
    run(() => again.slot()?.onValueChange(''));
    expect(keptForm(HERE)?.chosen?.runtime).toBe('claude-a');
  });

  it('is kept however long it is', () => {
    const h = page();
    const long = 'a'.repeat(100_000);
    type(h, 'prompt', long);
    expect(shown(reload(h), 'prompt')).toBe(long);
  });

  it('is gone once the ferret has started', async () => {
    const h = typed();
    await start(h);
    expect(h.navigated).toHaveLength(1);
    expect(shown(reload(h), 'prompt')).toBe('');
  });

  it('is gone too where the page stays because the start has something to say', async () => {
    const h = typed({ start: { id: 'f1', notice: 'Started without Fast.' } });
    await start(h);
    expect(h.navigated).toHaveLength(0);
    expect(shown(reload(h), 'prompt')).toBe('');
  });

  it('stays when the start is refused', async () => {
    const h = typed({ start: refused() });
    await start(h);
    expect(shown(reload(h), 'prompt')).toBe('Port the page');
  });

  it('stays gone when the person emptied the box', () => {
    const h = typed();
    type(h, 'prompt', '');
    const again = reload(h);
    expect(shown(again, 'prompt')).toBe('');
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('is kept apart for each machine', () => {
    const other = reload(typed(), { props: { daemon: 'daemon/b' } });
    expect(shown(other, 'prompt')).toBe('');
    type(other, 'prompt', 'For the other one');
    expect(shown(reload(other), 'prompt')).toBe('Port the page');
  });

  it('gives way to words handed over by another page, and is there again after them', () => {
    const handed = reload(typed(), { props: { initialPrompt: 'Ask me for jq' } });
    expect(shown(handed, 'prompt')).toBe('Ask me for jq');
    expect(shown(reload(handed), 'prompt')).toBe('Port the page');
    const changed = page({ reloaded: true, props: { initialPrompt: 'Ask me for jq' } });
    type(changed, 'prompt', 'Ask me for jq, and rg');
    const after = reload(changed);
    expect(shown(after, 'prompt')).toBe('Ask me for jq, and rg');
    type(after, 'prompt', '');
    expect(shown(reload(after), 'prompt')).toBe('Port the page');
  });

  it('keeps the words and takes the folder of the link that opened the page', () => {
    const linked = pressed(typed(), { initialFolder: '/work/pond' });
    expect(shown(linked, 'prompt')).toBe('Port the page');
    expect(shown(linked, 'folder')).toBe('/work/pond');
    expect(keptForm(HERE)?.folder).toBe('/work/garden');
  });

  it('keeps a folder changed after a link named one over a reload, and obeys the same link pressed again', () => {
    const props = { initialFolder: '/work/pond' };
    const h = page({ props: { entry: 'e1', ...props } });
    type(h, 'prompt', 'Dig');
    type(h, 'folder', '/work/garden');
    const again = reload(h, { props });
    expect(shown(again, 'folder')).toBe('/work/garden');
    const anew = pressed(again, props);
    expect(shown(anew, 'folder')).toBe('/work/pond');
    expect(shown(anew, 'prompt')).toBe('Dig');
  });

  it.each([
    [400, 'folder'],
    [503, 'login_unavailable'],
    [500, 'start_never_ran'],
  ])(
    'brings nothing of a refused start back but the words (%i %s), and obeys a Launch button',
    async (status, code) => {
      const h = typed({ start: refused(status, code) });
      await start(h);
      expect(keptForm(HERE)?.attempt).toBeUndefined();
      const launched = pressed(h, { initialAgent: 'claude-b' });
      expect(shown(launched, 'prompt')).toBe('Port the page');
      expect(launched.slot()).toMatchObject({ value: '', preferred: 'claude-b' });
    },
  );

  it('is not wiped by a second tab that only opens, nor by one that writes its own', () => {
    const first = page();
    const second = page({ reloaded: true });
    type(first, 'prompt', 'From the first tab');
    expect(keptForm(HERE)?.prompt).toBe('From the first tab');
    type(second, 'prompt', 'From the second tab');
    type(second, 'prompt', '');
    expect(keptForm(HERE)?.prompt).toBe('From the first tab');
  });

  it('works as ever where the browser keeps nothing, and says so when it has no room', () => {
    const real = globalThis.localStorage;
    const full = {
      getItem: () => null,
      removeItem: () => undefined,
      clear: () => undefined,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    const put = (value: unknown): void =>
      void Object.defineProperty(globalThis, 'localStorage', { configurable: true, value, writable: true });
    try {
      put(full);
      const h = typed();
      expect(shown(h, 'prompt')).toBe('Port the page');
      expect(marked(h, 'data-new-ferret-unkept')).toBe(1);
      type(h, 'prompt', '');
      expect(marked(h, 'data-new-ferret-unkept')).toBe(0);
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        get: () => {
          throw new Error('denied');
        },
      });
      expect(keptForm(HERE)).toBeUndefined();
      expect(keepForm(HERE, form('a', 'x'))).toBe(false);
    } finally {
      put(real);
    }
  });
});

describe('a reload in the middle of a start', () => {
  const sentAndLost = async (): Promise<Harness> => {
    const h = typed({ start: lost() });
    type(h, 'model', 'opus');
    await start(h);
    return h;
  };

  it('brings the whole form back, and the same press is the same request: one ferret', async () => {
    const h = await sentAndLost();
    const first = requestOf(posts(h)[0]);
    const again = reload(h);
    await settle();
    expect(shown(again, 'runtime')).toBe('claude-a');
    expect(shown(again, 'model')).toBe('opus');
    await start(again);
    expect(first).toBeDefined();
    expect(posts(again).map(requestOf)).toEqual([first]);
    expect(posts(again)[0]?.body).toEqual(posts(h)[0]?.body);
    expect(keptForm(HERE)).toBeUndefined();
  });

  it('is the same request too where the address named another folder and runtime than the start used', async () => {
    const props = { initialFolder: '/work/pond', initialAgent: 'claude-b' };
    const h = typed({ start: lost(), props });
    await start(h);
    const again = reload(h, { props });
    expect(shown(again, 'folder')).toBe('/work/garden');
    expect(shown(again, 'runtime')).toBe('claude-a');
    await start(again);
    expect(requestOf(posts(again)[0])).toBe(requestOf(posts(h)[0]));
  });

  it('is still the same request when the second try met a closed door: the first may have started the ferret', async () => {
    let tries = 0;
    const h = typed({
      start: () => {
        tries += 1;
        throw tries === 1 ? lost() : refused(403, 'unlock_required');
      },
    });
    await start(h);
    expect(tries).toBe(2);
    const again = reload(h);
    await start(again);
    expect(requestOf(posts(again)[0])).toBe(requestOf(posts(h)[0]));
  });

  it('gives way to a Launch button of another runtime: the words stay, the runtime is the button’s', async () => {
    const launched = pressed(await sentAndLost(), { initialAgent: 'claude-b' });
    expect(shown(launched, 'prompt')).toBe('Port the page');
    expect(launched.slot()).toMatchObject({ value: '', preferred: 'claude-b' });
  });

  it('does not come back after a Launch button of another runtime was pressed and a word changed there', async () => {
    const props = { initialAgent: 'claude-b' };
    const launched = pressed(await sentAndLost(), props);
    run(() => launched.slot()?.onValueChange('claude-b'));
    type(launched, 'prompt', 'Port the page, please');
    const again = reload(launched, { props: { entry: 'e2', ...props } });
    expect(shown(again, 'runtime')).toBe('claude-b');
    expect(shown(again, 'prompt')).toBe('Port the page, please');
    expect(keptForm(HERE)?.attempt).toBeUndefined();
  });

  it('is another request once the words are changed', async () => {
    const h = await sentAndLost();
    const first = requestOf(posts(h)[0]);
    const again = reload(h);
    type(again, 'prompt', 'Something else');
    await start(again);
    expect(requestOf(posts(again)[0])).not.toBe(first);
  });

  it('holds for an interactive ferret started with no words at all', async () => {
    const h = page({ start: lost() });
    type(h, 'folder', '/work/garden');
    type(h, 'runtime', 'claude-a');
    run(() =>
      h.view.root
        .findAll(node => node.props.id === 'fy-new-ferret-mode' && Array.isArray(node.props.options))[0]
        ?.props.onChange('interactive'),
    );
    await start(h);
    const again = reload(h);
    await start(again);
    expect(requestOf(posts(again)[0])).toBe(requestOf(posts(h)[0]));
  });

  /** How often the page has asked which ferret its request started, and was answered. */
  let answered = 0;
  const answering = (record: unknown, during?: Promise<void>): PageOptions => ({
    props: {
      client: scripted({
        'GET /v1/ferrets': [],
        'GET /v1/ferrets/by-request/:requestId': async () => {
          await during;
          answered += 1;
          return record;
        },
      }) as never,
    },
  });

  it('says the ferret is there already, empties the form and leads to it', async () => {
    const again = reload(await sentAndLost(), answering({ id: 'f7', state: 'working' }));
    await settle();
    expect(shown(again, 'prompt')).toBe('');
    expect(marked(again, 'data-new-ferret-notice')).toBe(1);
    expect(keptForm(HERE)).toBeUndefined();
    const open = again.view.root.findAll(node => node.type === 'button' && node.children.join('') === 'Open ferret')[0];
    run(() => open?.props.onClick());
    expect(again.navigated[0]).toContain('f7');
  });

  it('leaves the folder the link named, when an older start turns out to have run', async () => {
    const answer = answering({ id: 'f7', state: 'idle' });
    const linked = pressed(await sentAndLost(), { ...answer.props, initialFolder: '/work/pond' });
    await settle();
    expect(shown(linked, 'prompt')).toBe('');
    expect(shown(linked, 'folder')).toBe('/work/pond');
  });

  it('keeps the words while that ferret is still starting, or never ran', async () => {
    const h = await sentAndLost();
    answered = 0;
    const starting = reload(h, answering({ id: 'f7', state: 'starting' }));
    await settle();
    // Nothing changes here, so the row proves first that the page has asked and heard.
    expect(answered).toBe(1);
    expect(shown(starting, 'prompt')).toBe('Port the page');
    const stopped = reload(starting, answering({ id: 'f7', state: 'stopped' }));
    await settle();
    expect(answered).toBe(2);
    expect(shown(stopped, 'prompt')).toBe('Port the page');
    expect(marked(stopped, 'data-new-ferret-notice')).toBe(0);
  });

  it('keeps CHANGED words over a reload too: the start is compared by what it was SENT with, not by what was kept last', async () => {
    const h = await sentAndLost();
    type(h, 'prompt', 'A different, longer message');
    // The kept words are now the changed ones; the kept start still says what it was sent with.
    expect(keptForm(HERE)).toMatchObject({ prompt: 'A different, longer message' });
    const again = reload(h, answering({ id: 'f7', state: 'running' }));
    await settle();
    expect(shown(again, 'prompt')).toBe('A different, longer message');
    expect(marked(again, 'data-new-ferret-notice')).toBe(1);
    expect(keptForm(HERE)).toMatchObject({ prompt: 'A different, longer message' });
    expect(keptForm(HERE)?.attempt).toBeUndefined();
    expect(posts(again)).toHaveLength(0);
  });

  it('keeps words typed before the answer came: they are the next ferret’s', async () => {
    let answer = (): void => undefined;
    const during = new Promise<void>(done => {
      answer = done;
    });
    const again = reload(await sentAndLost(), answering({ id: 'f7', state: 'idle' }, during));
    type(again, 'prompt', 'And water the beans');
    answer();
    await settle();
    expect(shown(again, 'prompt')).toBe('And water the beans');
    expect(marked(again, 'data-new-ferret-notice')).toBe(1);
    expect(keptForm(HERE)).toMatchObject({ prompt: 'And water the beans' });
    expect(keptForm(HERE)?.attempt).toBeUndefined();
  });

  it('keeps words typed while the ferret was starting', async () => {
    let answer = (_: unknown): void => undefined;
    const h = typed({
      start: () =>
        new Promise(done => {
          answer = done;
        }),
    });
    // Pressed and left running: two `act` calls must never overlap, so the press is not awaited inside one.
    run(() => void startButton(h)?.props.onClick());
    await settle();
    type(h, 'prompt', 'The next one');
    answer({ id: 'f1' });
    await settle();
    expect(h.navigated).toHaveLength(1);
    expect(keptForm(HERE)).toMatchObject({ prompt: 'The next one' });
  });

  it('brings the conversation back that was picked to continue, for a reload and for an open start', () => {
    const picked: ContinuePick = {
      key: 'k',
      harness: 'codex',
      conversation: 'c1',
      folder: '/work/garden',
      title: 'The garden',
    };
    const chosen = {
      runtime: 'codex-b',
      model: '',
      mode: 'auto' as const,
      fast: true,
      remoteControl: false,
      harnessConversation: 'c1',
      conversationSource: { kind: 'computer' as const, row: 'a'.repeat(64) },
      harness: 'codex' as const,
    };
    const words = { prompt: 'Go on', title: 'Beds', folder: '/work/garden' };
    const attempt = startAttemptFor({ ...chosen, ...words });
    keepForm(HERE, { id: 'a', ...words, chosen, picked, link: { entry: 'e1' } });
    expect(openForm(HERE, { entry: 'e1' })).toMatchObject({ picked, attempt: undefined });
    expect(openForm(HERE, { entry: 'e2' })).toMatchObject({ picked: null, draft: { prompt: 'Go on', runtime: '' } });
    keepForm(HERE, { id: 'a', ...words, chosen, picked, attempt, link: { entry: 'e1' } });
    const opened = openForm(HERE, { entry: 'e2' });
    expect(opened.picked).toEqual(picked);
    expect(startAttemptFor(opened.draft, opened.attempt)).toEqual(attempt);
  });
});

describe('the task a form was opened for', () => {
  it('goes with the start, stands again after a reload, and never sticks to a form opened anew', () => {
    const task = { id: 'F3', title: 'Bird Search' };
    const opened = openForm(HERE, { entry: 'e1', folder: '/work/garden' }, 'Take over task &F3.', task);
    const draft = { ...opened.draft, runtime: 'claude-a' };
    const attempt = startAttemptFor(draft);
    expect(JSON.parse(attempt.payload)).toMatchObject({ card: 'F3', folder: '/work/garden' });

    const { prompt, title, folder, folderExact: _exact, ...chosen } = draft;
    const link = { entry: 'e1', folder: '/work/garden' };
    keepForm(HERE, { id: 'a', prompt, title, folder, chosen, attempt, link });
    const again = openForm(HERE, link);
    expect(again.draft.task).toEqual(task);
    expect(startAttemptFor(again.draft, again.attempt).requestId).toBe(attempt.requestId);
    expect(openForm(HERE, { entry: 'e2', folder: '/work/garden' }).draft.task).toBeUndefined();
  });
});

describe('the kept forms of a machine', () => {
  it('are a few, the newest first, and go one by one or all with the machine', () => {
    for (let at = 0; at < 12; at += 1) keepForm(HERE, form(`f${at}`, `words ${at}`));
    expect(JSON.parse(localStorage.getItem(KEY) ?? '{}').value).toHaveLength(10);
    expect(keptForm(HERE)?.prompt).toBe('words 11');
    dropForm(HERE, 'f11');
    dropForm(HERE, 'nobody');
    expect(keptForm(HERE)?.prompt).toBe('words 10');
    forgetForms(HERE);
    expect(keptForm(HERE)).toBeUndefined();
  });

  it('go when this browser is no longer paired with the machine, and only that machine’s', async () => {
    keepForm(HERE, form('a', 'here'));
    keepForm('daemon/b', form('b', 'there'));
    await ferretsApp.shell.forget?.(HERE);
    expect(keptForm(HERE)).toBeUndefined();
    expect(keptForm('daemon/b')?.prompt).toBe('there');
  });

  it('are nothing when what is stored is damaged', () => {
    localStorage.setItem(KEY, '{"format":1,"value":[{"id":7}]}');
    expect(keptForm(HERE)).toBeUndefined();
  });
});
