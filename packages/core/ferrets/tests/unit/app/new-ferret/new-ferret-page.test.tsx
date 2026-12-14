import { describe, expect, it } from 'bun:test';
import {
  MOVE_ACCOUNT_SLOT,
  NEW_FERRET_ACCOUNT_SLOT,
  isNewFerretAccountSlotProps,
  type ChosenFerretAccount,
} from '@ferretry/core-ferrets/contract';
import type { ReactTestInstance } from 'react-test-renderer';
import { run, runAsync } from '../support/react.ts';
import { page, StubPicker, summaryAt, type Harness } from './page-support.tsx';

/** The host element with this id: a composite that takes an `id` prop (the folder combobox) would match first. */
const input = (view: Harness['view'], id: string): ReactTestInstance => {
  const found = view.root.findAll(node => typeof node.type === 'string' && node.props.id === id).at(0);
  if (found === undefined) throw new Error(`missing element ${id}`);
  return found;
};

const change = (view: Harness['view'], id: string, value: string): void => {
  run(() => input(view, id).props.onChange({ target: { value } }));
};

const button = (view: Harness['view'], label: string): ReactTestInstance => {
  const found = view.root.findAll(node => node.type === 'button' && node.children.join('') === label).at(0);
  if (found === undefined) throw new Error(`missing button ${label}`);
  return found;
};

const fill = (view: Harness['view']): void => {
  change(view, 'fy-new-ferret-runtime', 'claude-auto-loge');
  change(view, 'fy-new-ferret-folder', '/work/ferretry');
  change(view, 'fy-new-ferret-prompt', 'Port the page');
};

const post = (h: Harness): { readonly body: unknown } | undefined =>
  h.calls.find(call => call.route === 'POST /v1/ferrets');

const CLAUDE: ChosenFerretAccount = {
  wrapper: 'claude-a',
  displayName: 'Claude A',
  kind: 'claude-code',
  defaultModel: 'opus',
  models: [
    { id: 'opus', available: true },
    { id: 'haiku', available: true },
    { id: 'sonnet-old', available: false },
  ],
};
const CODEX: ChosenFerretAccount = {
  ...CLAUDE,
  wrapper: 'codex-b',
  displayName: 'Codex B',
  kind: 'codex',
  defaultModel: null,
};

describe('NewFerretPage', () => {
  it('clears an incompatible native model when switching runtimes and refuses unavailable ids', async () => {
    const deepseek: ChosenFerretAccount = {
      ...CLAUDE,
      kind: 'opencode',
      wrapper: 'deepseek',
      defaultModel: null,
      requiresModel: true,
      models: [{ id: 'deepseek/flash', available: true }],
    };
    const mistral: ChosenFerretAccount = {
      ...deepseek,
      wrapper: 'mistral',
      models: [
        { id: 'mistral/codestral', available: true },
        { id: 'mistral/retired', available: false },
      ],
    };
    const h = page();
    run(() => {
      h.slot()!.onValueChange(deepseek.wrapper);
      h.slot()!.onChosen(deepseek);
    });
    change(h.view, 'fy-new-ferret-folder', '/fixture');
    change(h.view, 'fy-new-ferret-prompt', 'Inspect fixture');
    change(h.view, 'fy-new-ferret-model', 'deepseek/flash');
    expect(button(h.view, 'Create ferret').props.disabled).toBeFalse();
    run(() => {
      h.slot()!.onValueChange(mistral.wrapper);
      h.slot()!.onChosen(mistral);
    });
    expect(input(h.view, 'fy-new-ferret-model').props.value).toBe('');
    for (const invalid of ['deepseek/flash', 'mistral/retired', 'unknown']) {
      change(h.view, 'fy-new-ferret-model', invalid);
      expect(button(h.view, 'Create ferret').props.disabled).toBeTrue();
      await runAsync(async () => button(h.view, 'Create ferret').props.onClick());
      expect(post(h)).toBeUndefined();
    }
    change(h.view, 'fy-new-ferret-model', 'mistral/codestral');
    expect(button(h.view, 'Create ferret').props.disabled).toBeFalse();
    await runAsync(async () => button(h.view, 'Create ferret').props.onClick());
    expect(post(h)?.body).toMatchObject({ runtime: 'mistral', model: 'mistral/codestral' });
  });
  it('keeps Create off between choosing another native runtime and being told its models, so the old model is never sent', async () => {
    const native = (wrapper: string, model: string): ChosenFerretAccount => ({
      ...CLAUDE,
      kind: 'opencode',
      wrapper,
      defaultModel: null,
      requiresModel: true,
      models: [{ id: model, available: true }],
    });
    const deepseek = native('opencode-deepseek', 'deepseek/deepseek-v4-pro');
    const mistral = native('opencode-mistral', 'mistral/codestral');
    const h = page();
    run(() => {
      h.slot()!.onValueChange(deepseek.wrapper);
      h.slot()!.onChosen(deepseek);
    });
    change(h.view, 'fy-new-ferret-folder', '/fixture');
    change(h.view, 'fy-new-ferret-prompt', 'Inspect fixture');
    change(h.view, 'fy-new-ferret-model', 'deepseek/deepseek-v4-pro');
    expect(button(h.view, 'Create ferret').props.disabled).toBeFalse();
    // The picker's value changes first; the account it chose is delivered only after, in its own effect.
    run(() => h.slot()!.onValueChange(mistral.wrapper));
    expect(button(h.view, 'Create ferret').props.disabled).toBeTrue();
    await runAsync(async () => button(h.view, 'Create ferret').props.onClick());
    expect(post(h)).toBeUndefined();
    run(() => h.slot()!.onChosen(mistral));
    expect(button(h.view, 'Create ferret').props.disabled).toBeTrue();
    change(h.view, 'fy-new-ferret-model', 'mistral/codestral');
    expect(button(h.view, 'Create ferret').props.disabled).toBeFalse();
    await runAsync(async () => button(h.view, 'Create ferret').props.onClick());
    expect(post(h)?.body).toMatchObject({ runtime: 'opencode-mistral', model: 'mistral/codestral' });
  });
  it('requires an explicit model when a registered runtime has no exact discovery default', async () => {
    const account: ChosenFerretAccount = {
      ...CLAUDE,
      defaultModel: null,
      requiresModel: true,
      models: [{ id: 'deepseek/deepseek-flash', label: 'DeepSeek Flash', available: true, fast: false }],
    };
    const h = page({ panel: slot => <StubPicker account={account} slot={slot} /> });
    run(() => h.view.root.findByProps({ 'data-stub-runtime': account.wrapper }).props.onClick());
    change(h.view, 'fy-new-ferret-folder', '/work/ferretry');
    change(h.view, 'fy-new-ferret-prompt', 'Read the project');
    expect(button(h.view, 'Create ferret').props.disabled).toBeTrue();
    expect(JSON.stringify(h.view.toJSON())).toContain('Choose a model before creating this ferret.');
    change(h.view, 'fy-new-ferret-model', 'deepseek/deepseek-flash');
    expect(button(h.view, 'Create ferret').props.disabled).toBeFalse();
    await runAsync(async () => button(h.view, 'Create ferret').props.onClick());
    expect(post(h)?.body).toMatchObject({ model: 'deepseek/deepseek-flash' });
  });
  it('renders the typed fallback where no panel is contributed and keeps Create disabled until runtime, folder and prompt are present', () => {
    const { view } = page();

    expect(view.root.findByProps({ id: 'new-ferret-heading' }).children.join('')).toBe('New ferret');
    expect(input(view, 'fy-new-ferret-runtime').props.placeholder).toBe('e.g. claude-default');
    expect(input(view, 'fy-new-ferret-prompt').props.placeholder).toBe('Describe what you want the agent to do…');
    expect(button(view, 'Create ferret').props.disabled).toBeTrue();

    change(view, 'fy-new-ferret-runtime', 'claude-auto-loge');
    change(view, 'fy-new-ferret-prompt', 'Port the page');
    expect(button(view, 'Create ferret').props.disabled).toBeTrue();

    change(view, 'fy-new-ferret-folder', '/work/ferretry');
    expect(button(view, 'Create ferret').props.disabled).toBeFalse();
  });

  it('starts in fast mode only when the switch was pressed, and says what it costs on the form', async () => {
    const harness = page();
    const { view } = harness;
    expect(JSON.stringify(view.toJSON())).toContain('Fast mode can cost more.');
    fill(view);

    run(() => view.root.findByProps({ 'data-fast-switch': 'off' }).props.onClick());
    expect(view.root.findByProps({ 'data-fast-switch': 'on' }).props['aria-pressed']).toBeTrue();
    await runAsync(async () => button(view, 'Create ferret').props.onClick());
    expect(post(harness)?.body).toMatchObject({ fast: true });

    const untouched = page();
    fill(untouched.view);
    await runAsync(async () => button(untouched.view, 'Create ferret').props.onClick());
    expect(post(untouched)?.body).not.toHaveProperty('fast');
  });

  it('turns Fast off for a model with no fast mode, says why, and never sends fast for it', async () => {
    const account: ChosenFerretAccount = {
      ...CLAUDE,
      models: [
        { id: 'opus', label: 'Opus', available: true, fast: true },
        { id: 'haiku', label: 'Haiku', available: true, fast: false },
      ],
    };
    const harness = page({ panel: slot => <StubPicker account={account} slot={slot} /> });
    run(() => harness.view.root.findByProps({ 'data-stub-runtime': 'claude-a' }).props.onClick());
    // The runtime's own default (opus) has a fast mode: the switch works and fast is sent.
    expect(harness.view.root.findByProps({ 'data-fast-switch': 'off' }).props.disabled).toBeFalsy();
    run(() => harness.view.root.findByProps({ 'data-fast-switch': 'off' }).props.onClick());
    change(harness.view, 'fy-new-ferret-folder', '/work/x');
    change(harness.view, 'fy-new-ferret-prompt', 'Go');
    await runAsync(async () => button(harness.view, 'Create ferret').props.onClick());
    expect(post(harness)?.body).toMatchObject({ fast: true });

    // Typing a model that has none turns the switch off with the reason, and the request drops fast.
    const none = page({ panel: slot => <StubPicker account={account} slot={slot} /> });
    run(() => none.view.root.findByProps({ 'data-stub-runtime': 'claude-a' }).props.onClick());
    run(() => none.view.root.findByProps({ 'data-fast-switch': 'off' }).props.onClick());
    change(none.view, 'fy-new-ferret-model', 'haiku');
    expect(JSON.stringify(none.view.toJSON())).toContain('Haiku has no fast mode.');
    expect(none.view.root.findByProps({ 'data-fast-switch': 'off' }).props.disabled).toBeTrue();
    change(none.view, 'fy-new-ferret-folder', '/work/x');
    change(none.view, 'fy-new-ferret-prompt', 'Go');
    await runAsync(async () => button(none.view, 'Create ferret').props.onClick());
    expect(post(none)?.body).not.toHaveProperty('fast');
    expect(post(none)?.body).toMatchObject({ model: 'haiku' });
  });

  it('keeps Fast available for a model the panel could not say anything about', () => {
    const harness = page({ panel: slot => <StubPicker account={CLAUDE} slot={slot} /> });
    run(() => harness.view.root.findByProps({ 'data-stub-runtime': 'claude-a' }).props.onClick());
    expect(harness.view.root.findByProps({ 'data-fast-switch': 'off' }).props.disabled).toBeFalsy();
  });

  it('starts with Remote Control off, and sends it only when the Advanced options box was ticked', async () => {
    const harness = page();
    const box = (): ReactTestInstance => input(harness.view, 'fy-new-ferret-remote-control');
    expect(box().props.checked).toBeFalse();
    expect(box().props.disabled).toBeFalse();
    fill(harness.view);
    await runAsync(async () => button(harness.view, 'Create ferret').props.onClick());
    expect(post(harness)?.body).not.toHaveProperty('remoteControl');

    const ticked = page();
    fill(ticked.view);
    run(() => ticked.view.root.findByProps({ id: 'fy-new-ferret-remote-control' }).props.onChange());
    expect(ticked.view.root.findByProps({ id: 'fy-new-ferret-remote-control' }).props.checked).toBeTrue();
    await runAsync(async () => button(ticked.view, 'Create ferret').props.onClick());
    expect(post(ticked)?.body).toMatchObject({ remoteControl: true });
  });

  it('sends a typed task name as the title, and none when it was left empty (the first message names the ferret)', async () => {
    const named = page();
    fill(named.view);
    change(named.view, 'fy-new-ferret-title', 'Port the page');
    await runAsync(async () => button(named.view, 'Create ferret').props.onClick());
    expect(post(named)?.body).toMatchObject({ title: 'Port the page' });
    expect(post(named)?.body).not.toHaveProperty('label');

    const unnamed = page();
    fill(unnamed.view);
    await runAsync(async () => button(unnamed.view, 'Create ferret').props.onClick());
    expect(post(unnamed)?.body).not.toHaveProperty('title');
    expect(post(unnamed)?.body).not.toHaveProperty('label');
  });

  it('speaks the product, not the tool it replaced, and says what each mode means', () => {
    const { view } = page();
    const text = JSON.stringify(view.toJSON());

    expect(text).not.toMatch(/kteam|teammate|TUI|session/iu);
    expect(input(view, 'fy-new-ferret-title').props.placeholder).toBe('Named from your first message');
    expect(text).toContain('Task name');
    expect(text).not.toContain('groups related ferrets');
    expect(() => input(view, 'fy-new-ferret-label')).toThrow();
    expect(text).toContain('what you want the agent to do');
    expect(view.root.findByProps({ 'data-new-ferret-mode-meaning': '' }).findAllByType('dt')).toHaveLength(2);
    expect(text).toContain('the agent works through your request on its own');
    expect(text).toContain('opens a live terminal you type into, like a chat');
  });

  it('names no model in the override box when no runtime has been chosen', () => {
    const { view } = page();
    expect(input(view, 'fy-new-ferret-model').props.placeholder).toBe('');
  });

  it('says why Create is unavailable, and wears the outline look until it is not', () => {
    const { view } = page();
    const reason = (): string => view.root.findByProps({ id: 'fy-new-ferret-create-blocker' }).children.join('');

    expect(reason()).toBe('Choose a runtime first.');
    expect(button(view, 'Create ferret').props['data-variant']).toBeUndefined();
    expect(button(view, 'Create ferret').props['aria-describedby']).toBe('fy-new-ferret-create-blocker');

    change(view, 'fy-new-ferret-runtime', 'claude-auto-default');
    expect(reason()).toBe('Choose the folder the agent works in first.');

    change(view, 'fy-new-ferret-folder', '/work/ferretry');
    expect(reason()).toBe('Say what you want the agent to do first.');

    change(view, 'fy-new-ferret-prompt', 'Tidy the README');
    expect(view.root.findAllByProps({ id: 'fy-new-ferret-create-blocker' })).toHaveLength(0);
    expect(button(view, 'Create ferret').props['data-variant']).toBe('primary');
    expect(button(view, 'Create ferret').props['aria-describedby']).toBeUndefined();
  });

  it('allows an interactive ferret without an opening message and changes the prompt copy with the mode', () => {
    const { view } = page();
    change(view, 'fy-new-ferret-runtime', 'codex-auto-loge');
    change(view, 'fy-new-ferret-folder', '/work/ferretry');

    run(() => button(view, 'interactive').props.onClick());

    expect(input(view, 'fy-new-ferret-prompt').props.placeholder).toBe('(optional) first message…');
    expect(JSON.stringify(view.toJSON())).toContain('Opening message (optional)');
    expect(button(view, 'Create ferret').props.disabled).toBeFalse();
  });

  it('starts through the route key with trimmed text and navigates to the ferret’s chat on this daemon', async () => {
    const harness = page();
    change(harness.view, 'fy-new-ferret-runtime', ' claude-auto-loge ');
    change(harness.view, 'fy-new-ferret-folder', ' /work/ferretry ');
    change(harness.view, 'fy-new-ferret-prompt', ' Port the page ');

    await runAsync(async () => {
      button(harness.view, 'Create ferret').props.onClick();
      await Promise.resolve();
    });

    expect(harness.calls.filter(call => call.route === 'POST /v1/ferrets')).toEqual([
      {
        route: 'POST /v1/ferrets',
        params: undefined,
        query: undefined,
        body: { runtime: 'claude-auto-loge', folder: '/work/ferretry', mode: 'auto', prompt: 'Port the page' },
        headers: { 'x-fy-request-id': expect.any(String) },
      },
    ]);
    expect(harness.navigated).toEqual(['/d/daemon%2Fa/ferrets/new-ferret/chat']);
  });

  it('E-266 says “Started without Fast” in one plain line and waits for “Open ferret”, instead of leaving at once', async () => {
    const notice = 'Started without Fast: Codex’s model list is still loading; try again in a few seconds';
    const harness = page({ start: { id: 'new-ferret', notice } });
    fill(harness.view);

    await runAsync(async () => {
      button(harness.view, 'Create ferret').props.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(harness.view.root.findByProps({ 'data-new-ferret-notice': '' }).children.join('')).toBe(notice);
    expect(harness.navigated).toEqual([]);
    expect(
      harness.view.root.findAll(node => node.type === 'button' && node.children.join('') === 'Create ferret'),
    ).toEqual([]);

    run(() => button(harness.view, 'Open ferret').props.onClick());
    expect(harness.navigated).toEqual(['/d/daemon%2Fa/ferrets/new-ferret/chat']);
  });

  it('starts with the folder a project named in the box, and only prefills: the daemon still decides', async () => {
    const harness = page({
      props: { initialFolder: '/etc' },
      start: Object.assign(new Error('that folder is not allowed'), { status: 403 }),
    });
    expect(input(harness.view, 'fy-new-ferret-folder').props.value).toBe('/etc');
    change(harness.view, 'fy-new-ferret-runtime', 'claude-auto-loge');
    change(harness.view, 'fy-new-ferret-prompt', 'Port the page');

    await runAsync(async () => {
      button(harness.view, 'Create ferret').props.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });

    // The request carried the prefilled folder untouched; the daemon's own refusal is what the reader sees.
    expect(post(harness)?.body).toMatchObject({ folder: '/etc' });
    expect(harness.view.root.findByProps({ role: 'alert' }).children.join('')).toBe('that folder is not allowed');
    expect(harness.navigated).toEqual([]);
  });

  it('sends a prefilled folder exactly, trailing space and all, and trims it once the person edits the box', async () => {
    const prefilled = page({ props: { initialFolder: '/work/project ' } });
    change(prefilled.view, 'fy-new-ferret-runtime', 'claude-auto-loge');
    change(prefilled.view, 'fy-new-ferret-prompt', 'Go');
    await runAsync(async () => button(prefilled.view, 'Create ferret').props.onClick());
    expect(post(prefilled)?.body).toMatchObject({ folder: '/work/project ' });

    const typed = page({ props: { initialFolder: '/work/project ' } });
    change(typed.view, 'fy-new-ferret-runtime', 'claude-auto-loge');
    change(typed.view, 'fy-new-ferret-prompt', 'Go');
    change(typed.view, 'fy-new-ferret-folder', '/work/project ');
    change(typed.view, 'fy-new-ferret-folder', '/work/other ');
    await runAsync(async () => button(typed.view, 'Create ferret').props.onClick());
    expect(post(typed)?.body).toMatchObject({ folder: '/work/other' });
  });

  it('B5-24 shows a spinner on Create while the daemon answers, and a second press sends once', async () => {
    let answer: (value: unknown) => void = () => {};
    const harness = page({ start: () => new Promise(resolve => (answer = resolve)) });
    fill(harness.view);

    await runAsync(async () => {
      button(harness.view, 'Create ferret').props.onClick();
      await Promise.resolve();
    });

    const busy = harness.view.root.findAll(node => node.type === 'button' && node.props['aria-busy'] === true);
    expect(busy).toHaveLength(1);
    expect(busy[0]?.props.disabled).toBeTrue();
    await runAsync(async () => {
      busy[0]?.props.onClick?.({ preventDefault() {}, stopPropagation() {} });
      await Promise.resolve();
    });
    expect(harness.calls.filter(call => call.route === 'POST /v1/ferrets')).toHaveLength(1);

    await runAsync(async () => {
      answer({ id: 'new-ferret' });
      await Promise.resolve();
      await Promise.resolve();
    });
  });

  it('shows a daemon failure and makes the form actionable again', async () => {
    const harness = page({ start: Object.assign(new Error('daemon refused start'), { status: 409 }) });
    fill(harness.view);

    await runAsync(async () => {
      button(harness.view, 'Create ferret').props.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(harness.view.root.findByProps({ role: 'alert' }).children.join('')).toBe('daemon refused start');
    expect(button(harness.view, 'Create ferret').props.disabled).toBeFalse();
    expect(harness.navigated).toEqual([]);
  });

  it('resubmits the SAME draft after a lost answer with the same request id, and a changed draft with a new one', async () => {
    const harness = page({ start: new TypeError('fetch failed') });
    fill(harness.view);
    // A lost answer ends in a SHA-256 of the body, which WebCrypto computes on a thread pool: no count of microtask turns
    // bounds when it lands. So wait for what the person sees instead (the form actionable again), one `act` at a time.
    const actionable = (): boolean =>
      harness.view.root
        .findAll(node => node.type === 'button' && node.children.join('') === 'Create ferret')
        .some(node => node.props.disabled === false);
    const submit = async (): Promise<void> => {
      await runAsync(async () => {
        button(harness.view, 'Create ferret').props.onClick();
      });
      while (!actionable()) await runAsync(() => new Promise<void>(resolve => setTimeout(resolve, 0)));
    };
    const requestIds = () =>
      harness.calls
        .filter(call => call.route === 'POST /v1/ferrets')
        .map(call => call.headers?.['x-fy-request-id'] ?? '');

    await submit();
    const firstAttempt = new Set(requestIds());
    // The answer was lost: the form is actionable again, and the unchanged draft is sent again as the same request.
    expect(button(harness.view, 'Create ferret').props.disabled).toBeFalse();
    await submit();
    expect(new Set(requestIds())).toEqual(firstAttempt);
    expect(firstAttempt.size).toBe(1);

    // A genuinely new draft is a new start.
    change(harness.view, 'fy-new-ferret-prompt', 'Port another page');
    await submit();
    expect(new Set(requestIds()).size).toBe(2);
  });

  it('refuses a runtime the daemon could not name before sending anything', async () => {
    const harness = page();
    change(harness.view, 'fy-new-ferret-runtime', 'Not A Runtime!');
    change(harness.view, 'fy-new-ferret-folder', '/work/ferretry');
    change(harness.view, 'fy-new-ferret-prompt', 'Go');

    await runAsync(async () => {
      button(harness.view, 'Create ferret').props.onClick();
      await Promise.resolve();
    });

    expect(post(harness)).toBeUndefined();
    expect(harness.view.root.findByProps({ role: 'alert' })).toBeDefined();
  });

  it('returns to the current daemon home for cancel, and sends back through onBack', () => {
    const { navigated, backed, view } = page();

    run(() => button(view, '← Home').props.onClick());
    run(() => button(view, 'Cancel').props.onClick());

    expect(backed).toEqual(['/d/daemon%2Fa']);
    expect(navigated).toEqual(['/d/daemon%2Fa']);
  });

  it('offers the folders ferrets were started in, newest first, with typing a path as the way out', async () => {
    const harness = page({
      list: [summaryAt('/work/old/', '2026-01-01T00:00:00Z'), summaryAt('/work/new', '2026-02-01T00:00:00Z')],
    });
    await runAsync(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(harness.calls.some(call => call.route === 'GET /v1/ferrets')).toBeTrue();
    expect(input(harness.view, 'fy-new-ferret-folder').props.placeholder).toBe(
      'Choose a folder, or type its full path',
    );
    // The typed text is what is sent, whatever was or was not offered.
    change(harness.view, 'fy-new-ferret-folder', '/somewhere/else');
    change(harness.view, 'fy-new-ferret-runtime', 'claude-a');
    change(harness.view, 'fy-new-ferret-prompt', 'Go');
    await runAsync(async () =>
      harness.view.root
        .findAll(n => n.type === 'button' && n.children.join('') === 'Create ferret')[0]
        ?.props.onClick(),
    );
    expect(post(harness)?.body).toMatchObject({ folder: '/somewhere/else' });
  });

  it('still starts when the ferret list cannot be read', async () => {
    const harness = page({ list: new Error('daemon unreachable') });
    await runAsync(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(input(harness.view, 'fy-new-ferret-folder').props.placeholder).toBe('Full path, e.g. /home/you/my-project');
    fill(harness.view);
    await runAsync(async () => button(harness.view, 'Create ferret').props.onClick());
    expect(harness.navigated).toEqual(['/d/daemon%2Fa/ferrets/new-ferret/chat']);
  });
});

describe('NewFerretPage › the offered runtime slot', () => {
  it('hands the contract’s props to whatever draws the slot, and no typed box beside a picker', () => {
    const harness = page({ panel: slot => <StubPicker account={CLAUDE} slot={slot} /> });
    const slot = harness.slot();
    expect(NEW_FERRET_ACCOUNT_SLOT).toBe('ferrets.new-ferret-account');
    expect(MOVE_ACCOUNT_SLOT).not.toBe(NEW_FERRET_ACCOUNT_SLOT);
    expect(isNewFerretAccountSlotProps(slot)).toBeTrue();
    expect(slot).toMatchObject({
      value: '',
      fallbackId: 'fy-new-ferret-runtime',
      labelId: 'fy-new-ferret-runtime-label',
      fallbackPlaceholder: 'e.g. claude-default',
    });
    expect(harness.view.root.findAllByProps({ id: 'fy-new-ferret-runtime' })).toHaveLength(0);
  });

  it('writes the proposed wrapper into the draft and starts on it', async () => {
    const harness = page({ panel: slot => <StubPicker account={CLAUDE} slot={slot} /> });
    run(() => harness.view.root.findByProps({ 'data-stub-runtime': 'claude-a' }).props.onClick());
    change(harness.view, 'fy-new-ferret-folder', '/work/x');
    change(harness.view, 'fy-new-ferret-prompt', 'Go');
    await runAsync(async () => button(harness.view, 'Create ferret').props.onClick());
    expect(post(harness)?.body).toMatchObject({ runtime: 'claude-a', folder: '/work/x' });
  });

  it('reads a chosen runtime’s models as SUGGESTIONS and leaves the model unset', async () => {
    const harness = page({ panel: slot => <StubPicker account={CLAUDE} slot={slot} /> });
    run(() => harness.view.root.findByProps({ 'data-stub-runtime': 'claude-a' }).props.onClick());
    const model = input(harness.view, 'fy-new-ferret-model');
    expect(model.props.placeholder).toBe('default: opus');
    const options = harness.view.root.findAllByType('option').map(option => option.props.value);
    expect(options).toEqual(['opus', 'haiku']);
    change(harness.view, 'fy-new-ferret-folder', '/work/x');
    change(harness.view, 'fy-new-ferret-prompt', 'Go');
    await runAsync(async () => button(harness.view, 'Create ferret').props.onClick());
    expect(post(harness)?.body).not.toHaveProperty('model');
  });

  it('drops the suggestions when the reader types another runtime over the chosen one', () => {
    const harness = page({ panel: slot => <StubPicker account={CLAUDE} slot={slot} /> });
    run(() => harness.view.root.findByProps({ 'data-stub-runtime': 'claude-a' }).props.onClick());
    expect(input(harness.view, 'fy-new-ferret-model').props.placeholder).toBe('default: opus');
    run(() => harness.slot()?.onValueChange('something-else'));
    expect(input(harness.view, 'fy-new-ferret-model').props.placeholder).toBe('');
  });

  it("lists a catalog login's models in a select box, and starts on the one chosen", async () => {
    const catalog: ChosenFerretAccount = { ...CLAUDE, modelCatalog: { id: 'zai', label: 'Z.ai', customIds: false } };
    const harness = page({ panel: slot => <StubPicker account={catalog} slot={slot} /> });
    run(() => harness.view.root.findByProps({ 'data-stub-runtime': 'claude-a' }).props.onClick());
    // The model field is the app's own select box (`SelectBox`): its props are the list and the write.
    const select = harness.view.root.find(
      node =>
        typeof node.type !== 'string' && node.props.id === 'fy-new-ferret-model' && Array.isArray(node.props.options),
    );
    expect(select.props.options.map((option: { value: string }) => option.value)).toEqual([
      '',
      'opus',
      'haiku',
      'sonnet-old',
    ]);
    run(() => select.props.onChange('haiku'));
    change(harness.view, 'fy-new-ferret-folder', '/work/x');
    change(harness.view, 'fy-new-ferret-prompt', 'Go');
    await runAsync(async () => button(harness.view, 'Create ferret').props.onClick());
    expect(post(harness)?.body).toMatchObject({ runtime: 'claude-a', model: 'haiku' });
  });

  it("offers the models a login's live list adds, and starts on the one chosen from it (the default stays the catalog's)", async () => {
    const live = {
      list: { fetchedAt: new Date().toISOString(), complete: true, ids: ['opus', 'haiku', 'fresh-1'] },
    };
    const catalog: ChosenFerretAccount = {
      ...CLAUDE,
      modelCatalog: { id: 'zai', label: 'Z.ai', customIds: false },
      live,
    };
    const harness = page({ panel: slot => <StubPicker account={catalog} slot={slot} /> });
    run(() => harness.view.root.findByProps({ 'data-stub-runtime': 'claude-a' }).props.onClick());
    const select = harness.view.root.find(
      node =>
        typeof node.type !== 'string' && node.props.id === 'fy-new-ferret-model' && Array.isArray(node.props.options),
    );
    const options = select.props.options as { value: string; group?: string }[];
    expect(options.map(option => option.value)).toEqual(['', 'opus', 'haiku', 'sonnet-old', 'fresh-1']);
    expect(options.find(option => option.value === 'fresh-1')?.group).toBe('New from Z.ai');
    run(() => select.props.onChange('fresh-1'));
    change(harness.view, 'fy-new-ferret-folder', '/work/x');
    change(harness.view, 'fy-new-ferret-prompt', 'Go');
    await runAsync(async () => button(harness.view, 'Create ferret').props.onClick());
    expect(post(harness)?.body).toMatchObject({ runtime: 'claude-a', model: 'fresh-1' });
  });

  describe('the model follows the runtime (a model typed for one provider never reaches another)', () => {
    const zai: ChosenFerretAccount = {
      ...CLAUDE,
      wrapper: 'claude-zai',
      displayName: 'Claude Z.ai',
      defaultModel: 'glm-5.4',
      models: [
        { id: 'glm-5.3', available: true },
        { id: 'glm-5.4', available: true },
      ],
      modelCatalog: { id: 'zai', label: 'Z.ai', customIds: false },
    };
    const minimax: ChosenFerretAccount = {
      ...CLAUDE,
      wrapper: 'claude-minimax',
      displayName: 'Claude MiniMax',
      defaultModel: 'MiniMax-M4',
      models: [
        { id: 'MiniMax-M4', available: true },
        { id: 'MiniMax-M3', available: true },
      ],
      modelCatalog: { id: 'minimax', label: 'MiniMax', customIds: false },
    };
    const choose = (h: Harness, account: ChosenFerretAccount): void =>
      run(() => {
        h.slot()!.onValueChange(account.wrapper);
        h.slot()!.onChosen(account);
      });
    const select = (h: Harness): ReactTestInstance =>
      h.view.root.find(
        node =>
          typeof node.type !== 'string' && node.props.id === 'fy-new-ferret-model' && Array.isArray(node.props.options),
      );
    const readyToStart = (h: Harness): void => {
      change(h.view, 'fy-new-ferret-folder', '/work/x');
      change(h.view, 'fy-new-ferret-prompt', 'Go');
    };

    it('drops glm-5.3 when the runtime changes to a MiniMax login: the box says Login default and the start carries no model', async () => {
      const h = page();
      choose(h, zai);
      run(() => select(h).props.onChange('glm-5.3'));
      readyToStart(h);
      choose(h, minimax);
      expect(select(h).props.value).toBe('');
      expect(button(h.view, 'Create ferret').props.disabled).toBeFalse();
      await runAsync(async () => button(h.view, 'Create ferret').props.onClick());
      expect(post(h)?.body).toMatchObject({ runtime: 'claude-minimax' });
      expect(post(h)?.body).not.toHaveProperty('model');
    });

    it('keeps a typed custom id on a runtime that takes any id', async () => {
      const custom: ChosenFerretAccount = {
        ...minimax,
        modelCatalog: { id: 'minimax', label: 'MiniMax', customIds: true },
      };
      const h = page();
      choose(h, zai);
      run(() => select(h).props.onChange('glm-5.3'));
      readyToStart(h);
      choose(h, custom);
      // A typed id shows in the box's own custom mode, and is what the start carries.
      expect(select(h).props.value).toBe(' custom');
      expect(button(h.view, 'Create ferret').props.disabled).toBeFalse();
      await runAsync(async () => button(h.view, 'Create ferret').props.onClick());
      expect(post(h)?.body).toMatchObject({ runtime: 'claude-minimax', model: 'glm-5.3' });
    });

    it('keeps the model when both runtimes offer it', async () => {
      const zaiToo: ChosenFerretAccount = { ...zai, wrapper: 'claude-zai-two', displayName: 'Claude Z.ai two' };
      const h = page();
      choose(h, zai);
      run(() => select(h).props.onChange('glm-5.3'));
      readyToStart(h);
      choose(h, zaiToo);
      expect(select(h).props.value).toBe('glm-5.3');
      await runAsync(async () => button(h.view, 'Create ferret').props.onClick());
      expect(post(h)?.body).toMatchObject({ runtime: 'claude-zai-two', model: 'glm-5.3' });
    });
  });

  it('takes the Remote Control box away from a Codex runtime, says why, and never sends it', async () => {
    const harness = page({ panel: slot => <StubPicker account={CODEX} slot={slot} /> });
    run(() => harness.view.root.findByProps({ 'data-stub-runtime': 'codex-b' }).props.onClick());
    const box = harness.view.root.findByProps({ id: 'fy-new-ferret-remote-control' });
    expect(box.props.disabled).toBeTrue();
    expect(JSON.stringify(harness.view.toJSON())).toContain('Codex has no Remote Control.');
    run(() => box.props.onChange());
    change(harness.view, 'fy-new-ferret-folder', '/work/x');
    change(harness.view, 'fy-new-ferret-prompt', 'Go');
    await runAsync(async () => button(harness.view, 'Create ferret').props.onClick());
    expect(post(harness)?.body).not.toHaveProperty('remoteControl');
  });

  it('passes the Launch button’s runtime as a hint only, and starts nothing from it', () => {
    const harness = page({
      props: { initialAgent: 'codex-b' },
      panel: slot => <StubPicker account={CODEX} slot={slot} />,
    });
    expect(harness.slot()).toMatchObject({ preferred: 'codex-b', value: '' });
    expect(post(harness)).toBeUndefined();
    const plain = page({ panel: slot => <StubPicker account={CODEX} slot={slot} /> });
    expect(plain.slot()).not.toHaveProperty('preferred');
  });

  it('says in one sentence that no runtime can run a ferret, and why Create is unavailable', () => {
    const harness = page({ panel: slot => <StubPicker account={CODEX} noAccounts slot={slot} /> });
    const text = JSON.stringify(harness.view.toJSON());
    expect(text).toContain('No runtime on this machine can run ferrets yet.');
    expect(harness.view.root.findByProps({ id: 'fy-new-ferret-create-blocker' }).children.join('')).toBe(
      'No runtime can run a ferret yet — add a login first.',
    );
  });

  it('opens the daemon’s Logins settings, where a login is added, from the no-runtime notice', () => {
    const harness = page({ panel: slot => <StubPicker account={CODEX} noAccounts slot={slot} /> });
    run(() => button(harness.view, 'Add a login').props.onClick());
    expect(harness.navigated).toEqual(['/d/daemon%2Fa/settings/logins/logins']);
  });
});
