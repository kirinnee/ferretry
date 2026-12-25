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

/** Names a runtime through the slot, as the picker would, whatever the Runtime field looks like. */
const setRuntime = (h: Harness, wrapper: string): void => run(() => h.slot()?.onValueChange(wrapper));

const fill = (h: Harness): void => {
  setRuntime(h, 'claude-auto-loge');
  change(h.view, 'fy-new-ferret-folder', '/work/ferretry');
  change(h.view, 'fy-new-ferret-prompt', 'Port the page');
};

/** The Mode picker: the app's select box, found by its id and its list. */
const modePicker = (view: Harness['view']): ReactTestInstance =>
  view.root.find(
    node =>
      typeof node.type !== 'string' && node.props.id === 'fy-new-ferret-mode' && Array.isArray(node.props.options),
  );
const chooseMode = (view: Harness['view'], mode: 'auto' | 'interactive'): void =>
  run(() => modePicker(view).props.onChange(mode));
const text = (view: Harness['view']): string => JSON.stringify(view.toJSON());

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
    expect(button(h.view, 'Start ferret').props.disabled).toBeFalse();
    run(() => {
      h.slot()!.onValueChange(mistral.wrapper);
      h.slot()!.onChosen(mistral);
    });
    expect(input(h.view, 'fy-new-ferret-model').props.value).toBe('');
    for (const invalid of ['deepseek/flash', 'mistral/retired', 'unknown']) {
      change(h.view, 'fy-new-ferret-model', invalid);
      expect(button(h.view, 'Start ferret').props.disabled).toBeTrue();
      await runAsync(async () => button(h.view, 'Start ferret').props.onClick());
      expect(post(h)).toBeUndefined();
    }
    change(h.view, 'fy-new-ferret-model', 'mistral/codestral');
    expect(button(h.view, 'Start ferret').props.disabled).toBeFalse();
    await runAsync(async () => button(h.view, 'Start ferret').props.onClick());
    expect(post(h)?.body).toMatchObject({ runtime: 'mistral', model: 'mistral/codestral' });
  });
  it('keeps Start off between choosing another native runtime and being told its models, so the old model is never sent', async () => {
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
    expect(button(h.view, 'Start ferret').props.disabled).toBeFalse();
    // The picker's value changes first; the account it chose is delivered only after, in its own effect.
    run(() => h.slot()!.onValueChange(mistral.wrapper));
    expect(button(h.view, 'Start ferret').props.disabled).toBeTrue();
    await runAsync(async () => button(h.view, 'Start ferret').props.onClick());
    expect(post(h)).toBeUndefined();
    run(() => h.slot()!.onChosen(mistral));
    expect(button(h.view, 'Start ferret').props.disabled).toBeTrue();
    change(h.view, 'fy-new-ferret-model', 'mistral/codestral');
    expect(button(h.view, 'Start ferret').props.disabled).toBeFalse();
    await runAsync(async () => button(h.view, 'Start ferret').props.onClick());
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
    expect(button(h.view, 'Start ferret').props.disabled).toBeTrue();
    expect(JSON.stringify(h.view.toJSON())).toContain('Choose a model before creating this ferret.');
    change(h.view, 'fy-new-ferret-model', 'deepseek/deepseek-flash');
    expect(button(h.view, 'Start ferret').props.disabled).toBeFalse();
    await runAsync(async () => button(h.view, 'Start ferret').props.onClick());
    expect(post(h)?.body).toMatchObject({ model: 'deepseek/deepseek-flash' });
  });
  it('renders the typed fallback where no panel is contributed and keeps Start disabled until runtime, folder and prompt are present', () => {
    const h = page();
    const { view } = h;
    chooseMode(view, 'auto');

    expect(view.root.findByProps({ id: 'new-ferret-heading' }).children.join('')).toBe('New ferret');
    expect(input(view, 'fy-new-ferret-runtime').props.placeholder).toBe('e.g. claude-default');
    expect(input(view, 'fy-new-ferret-prompt').props.placeholder).toBe('Describe the task…');
    expect(button(view, 'Start ferret').props.disabled).toBeTrue();

    setRuntime(h, 'claude-auto-loge');
    change(view, 'fy-new-ferret-prompt', 'Port the page');
    expect(button(view, 'Start ferret').props.disabled).toBeTrue();

    change(view, 'fy-new-ferret-folder', '/work/ferretry');
    expect(button(view, 'Start ferret').props.disabled).toBeFalse();
  });

  it('starts in fast mode only when the switch was pressed, shows what it costs while it is on, and always describes the switch with it', async () => {
    const harness = page();
    const { view } = harness;
    fill(harness);
    const description = (): string => view.root.findByProps({ id: 'fy-new-ferret-fast-reason' }).children.join('');
    // Off: the cost is not on the form, but it is the switch's description for a screen reader and its tooltip.
    expect(view.root.findAllByProps({ 'data-new-ferret-fast-cost': '' })).toHaveLength(0);
    expect(description()).toBe('Fast mode can cost more.');
    expect(view.root.findByProps({ 'data-fast-switch': 'off' }).props['aria-describedby']).toBe(
      'fy-new-ferret-fast-reason',
    );

    run(() => view.root.findByProps({ 'data-fast-switch': 'off' }).props.onClick());
    expect(view.root.findByProps({ 'data-fast-switch': 'on' }).props['aria-pressed']).toBeTrue();
    expect(view.root.findByProps({ 'data-new-ferret-fast-cost': '' }).children.join('')).toBe(
      'Fast mode can cost more.',
    );
    expect(description()).toBe('Fast mode can cost more.');
    await runAsync(async () => button(view, 'Start ferret').props.onClick());
    expect(post(harness)?.body).toMatchObject({ fast: true });

    const untouched = page();
    fill(untouched);
    await runAsync(async () => button(untouched.view, 'Start ferret').props.onClick());
    expect(post(untouched)?.body).not.toHaveProperty('fast');
  });

  it('turns Fast off for a model with no fast mode, says why instead of the cost, and never sends fast for it', async () => {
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
    await runAsync(async () => button(harness.view, 'Start ferret').props.onClick());
    expect(post(harness)?.body).toMatchObject({ fast: true });

    // Typing a model that has none turns the switch off; the reason replaces the cost everywhere, and the request drops fast.
    const none = page({ panel: slot => <StubPicker account={account} slot={slot} /> });
    run(() => none.view.root.findByProps({ 'data-stub-runtime': 'claude-a' }).props.onClick());
    run(() => none.view.root.findByProps({ 'data-fast-switch': 'off' }).props.onClick());
    change(none.view, 'fy-new-ferret-model', 'haiku');
    expect(none.view.root.findByProps({ id: 'fy-new-ferret-fast-reason' }).children.join('')).toBe(
      'Haiku has no fast mode.',
    );
    expect(none.view.root.findByProps({ 'data-fast-switch': 'off' }).props.title).toBe('Haiku has no fast mode.');
    expect(none.view.root.findByProps({ 'data-fast-switch': 'off' }).props.disabled).toBeTrue();
    expect(
      none.view.root.findAllByProps({ 'data-new-ferret-fast-cost': '' }),
      'no cost beside a switch that is off',
    ).toHaveLength(0);
    expect(text(none.view)).not.toContain('Fast mode can cost more.');
    change(none.view, 'fy-new-ferret-folder', '/work/x');
    change(none.view, 'fy-new-ferret-prompt', 'Go');
    await runAsync(async () => button(none.view, 'Start ferret').props.onClick());
    expect(post(none)?.body).not.toHaveProperty('fast');
    expect(post(none)?.body).toMatchObject({ model: 'haiku' });
  });

  it('keeps Fast available for a model the panel could not say anything about', () => {
    const harness = page({ panel: slot => <StubPicker account={CLAUDE} slot={slot} /> });
    run(() => harness.view.root.findByProps({ 'data-stub-runtime': 'claude-a' }).props.onClick());
    expect(harness.view.root.findByProps({ 'data-fast-switch': 'off' }).props.disabled).toBeFalsy();
  });

  it('starts with Remote Control off, and sends it only when the box under More options was ticked', async () => {
    const harness = page();
    const box = (): ReactTestInstance => input(harness.view, 'fy-new-ferret-remote-control');
    expect(box().props.checked).toBeFalse();
    expect(box().props.disabled).toBeFalse();
    fill(harness);
    await runAsync(async () => button(harness.view, 'Start ferret').props.onClick());
    expect(post(harness)?.body).not.toHaveProperty('remoteControl');

    const ticked = page();
    fill(ticked);
    run(() => ticked.view.root.findByProps({ id: 'fy-new-ferret-remote-control' }).props.onChange());
    expect(ticked.view.root.findByProps({ id: 'fy-new-ferret-remote-control' }).props.checked).toBeTrue();
    await runAsync(async () => button(ticked.view, 'Start ferret').props.onClick());
    expect(post(ticked)?.body).toMatchObject({ remoteControl: true });
  });

  it('sends a typed task name as the title, and none when it was left empty (the first message names the ferret)', async () => {
    const named = page();
    fill(named);
    change(named.view, 'fy-new-ferret-title', 'Port the page');
    await runAsync(async () => button(named.view, 'Start ferret').props.onClick());
    expect(post(named)?.body).toMatchObject({ title: 'Port the page' });
    expect(post(named)?.body).not.toHaveProperty('label');

    const unnamed = page();
    fill(unnamed);
    await runAsync(async () => button(unnamed.view, 'Start ferret').props.onClick());
    expect(post(unnamed)?.body).not.toHaveProperty('title');
    expect(post(unnamed)?.body).not.toHaveProperty('label');
  });

  it('speaks the product, not the tool it replaced, and labels the prompt for what a person writes', () => {
    const { view } = page();
    const words = text(view);

    expect(words).not.toMatch(/kteam|teammate|TUI|session/iu);
    expect(words).toContain('What should it do?');
    expect(words).toContain('More options');
    expect(input(view, 'fy-new-ferret-title').props.maxLength).toBe(120);
    expect(() => input(view, 'fy-new-ferret-label')).toThrow();
    for (const gone of ['Task name', 'Opening message', 'Advanced', 'Model override'])
      expect(words).not.toContain(gone);
  });

  it('picks the mode from one picker that lists both, sends the one chosen and says under it what it means', async () => {
    const harness = page();
    fill(harness);
    const options = modePicker(harness.view).props.options as { value: string; label: string; hint: string }[];
    expect(options.map(option => [option.value, option.label])).toEqual([
      ['auto', 'Auto'],
      ['interactive', 'Interactive'],
    ]);
    const hint = (): string =>
      harness.view.root
        .findAll(node => node.type === 'p' && node.props.className?.includes('text-muted'))
        .map(node => node.children.join(''))
        .join('|');
    // The form starts Interactive: a ferret a person makes from it is theirs. Auto is one tap away.
    expect(hint()).toContain('A live chat you type into');
    expect(modePicker(harness.view).props.value).toBe('interactive');

    chooseMode(harness.view, 'auto');
    expect(modePicker(harness.view).props.value).toBe('auto');
    expect(hint()).toContain('Works through your request on its own');
    expect(hint()).not.toContain('A live chat you type into');
    await runAsync(async () => button(harness.view, 'Start ferret').props.onClick());
    expect(post(harness)?.body).toMatchObject({ mode: 'auto' });
  });

  it('names no model in the Model box when no runtime has been chosen', () => {
    const { view } = page();
    expect(input(view, 'fy-new-ferret-model').props.placeholder).toBe('');
  });

  it('says why Start is unavailable, and wears the outline look until it is not', () => {
    const h = page();
    const { view } = h;
    const reason = (): string => view.root.findByProps({ id: 'fy-new-ferret-create-blocker' }).children.join('');

    chooseMode(view, 'auto');
    expect(reason()).toBe('Choose a runtime first.');
    expect(button(view, 'Start ferret').props['data-variant']).toBeUndefined();
    expect(button(view, 'Start ferret').props['aria-describedby']).toBe('fy-new-ferret-create-blocker');

    setRuntime(h, 'claude-auto-default');
    expect(reason()).toBe('Choose the folder it works in first.');

    change(view, 'fy-new-ferret-folder', '/work/ferretry');
    expect(reason()).toBe('Say what it should do first.');

    change(view, 'fy-new-ferret-prompt', 'Tidy the README');
    expect(view.root.findAllByProps({ id: 'fy-new-ferret-create-blocker' })).toHaveLength(0);
    expect(button(view, 'Start ferret').props['data-variant']).toBe('primary');
    expect(button(view, 'Start ferret').props['aria-describedby']).toBeUndefined();
  });

  it('starts Interactive: a ferret without a first message is allowed and the prompt is marked optional; Auto asks for the task', () => {
    const h = page();
    setRuntime(h, 'codex-auto-loge');
    change(h.view, 'fy-new-ferret-folder', '/work/ferretry');

    expect(input(h.view, 'fy-new-ferret-prompt').props.placeholder).toBe('First message');
    expect(text(h.view)).toContain('optional');
    expect(button(h.view, 'Start ferret').props.disabled).toBeFalse();

    chooseMode(h.view, 'auto');

    expect(input(h.view, 'fy-new-ferret-prompt').props.placeholder).toBe('Describe the task…');
    expect(text(h.view)).not.toContain('optional');
    expect(button(h.view, 'Start ferret').props.disabled).toBeTrue();
  });

  it('starts through the route key with trimmed text and navigates to the ferret’s chat on this daemon', async () => {
    const harness = page();
    setRuntime(harness, ' claude-auto-loge ');
    change(harness.view, 'fy-new-ferret-folder', ' /work/ferretry ');
    change(harness.view, 'fy-new-ferret-prompt', ' Port the page ');

    await runAsync(async () => {
      button(harness.view, 'Start ferret').props.onClick();
      await Promise.resolve();
    });

    expect(harness.calls.filter(call => call.route === 'POST /v1/ferrets')).toEqual([
      {
        route: 'POST /v1/ferrets',
        params: undefined,
        query: undefined,
        body: { runtime: 'claude-auto-loge', folder: '/work/ferretry', mode: 'interactive', prompt: 'Port the page' },
        headers: { 'x-fy-request-id': expect.any(String) },
      },
    ]);
    expect(harness.navigated).toEqual(['/d/daemon%2Fa/ferrets/new-ferret/chat']);
  });

  it('E-266 says “Started without Fast” in one plain line and waits for “Open ferret”, instead of leaving at once', async () => {
    const notice = 'Started without Fast: Codex’s model list is still loading; try again in a few seconds';
    const harness = page({ start: { id: 'new-ferret', notice } });
    fill(harness);

    await runAsync(async () => {
      button(harness.view, 'Start ferret').props.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(harness.view.root.findByProps({ 'data-new-ferret-notice': '' }).children.join('')).toBe(notice);
    expect(harness.navigated).toEqual([]);
    expect(
      harness.view.root.findAll(node => node.type === 'button' && node.children.join('') === 'Start ferret'),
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
    setRuntime(harness, 'claude-auto-loge');
    change(harness.view, 'fy-new-ferret-prompt', 'Port the page');

    await runAsync(async () => {
      button(harness.view, 'Start ferret').props.onClick();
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
    setRuntime(prefilled, 'claude-auto-loge');
    change(prefilled.view, 'fy-new-ferret-prompt', 'Go');
    await runAsync(async () => button(prefilled.view, 'Start ferret').props.onClick());
    expect(post(prefilled)?.body).toMatchObject({ folder: '/work/project ' });

    const typed = page({ props: { initialFolder: '/work/project ' } });
    setRuntime(typed, 'claude-auto-loge');
    change(typed.view, 'fy-new-ferret-prompt', 'Go');
    change(typed.view, 'fy-new-ferret-folder', '/work/project ');
    change(typed.view, 'fy-new-ferret-folder', '/work/other ');
    await runAsync(async () => button(typed.view, 'Start ferret').props.onClick());
    expect(post(typed)?.body).toMatchObject({ folder: '/work/other' });
  });

  it('B5-24 shows a spinner on Start while the daemon answers, and a second press sends once', async () => {
    let answer: (value: unknown) => void = () => {};
    const harness = page({ start: () => new Promise(resolve => (answer = resolve)) });
    fill(harness);

    await runAsync(async () => {
      button(harness.view, 'Start ferret').props.onClick();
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

  it('shows a refused start right under the prompt, keeps every field, and the retry is the same request', async () => {
    const harness = page({ start: Object.assign(new Error('daemon refused start'), { status: 409 }) });
    fill(harness);
    change(harness.view, 'fy-new-ferret-model', 'opus');
    change(harness.view, 'fy-new-ferret-title', 'Port it');
    chooseMode(harness.view, 'interactive');
    const ids = (): string[] =>
      harness.calls
        .filter(call => call.route === 'POST /v1/ferrets')
        .map(call => call.headers?.['x-fy-request-id'] ?? '');

    await runAsync(async () => {
      button(harness.view, 'Start ferret').props.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });

    const alert = harness.view.root.findByProps({ role: 'alert' });
    expect(alert.children.join('')).toBe('daemon refused start');
    // Under the prompt box, in the prompt's own block: not at the foot of the page.
    expect(alert.parent?.findAll(node => node.props.id === 'fy-new-ferret-prompt').length).toBeGreaterThan(0);
    expect(button(harness.view, 'Start ferret').props.disabled).toBeFalse();
    expect(harness.navigated).toEqual([]);
    expect(input(harness.view, 'fy-new-ferret-prompt').props.value).toBe('Port the page');
    expect(input(harness.view, 'fy-new-ferret-folder').props.value).toBe('/work/ferretry');
    expect(input(harness.view, 'fy-new-ferret-model').props.value).toBe('opus');
    expect(input(harness.view, 'fy-new-ferret-title').props.value).toBe('Port it');
    expect(modePicker(harness.view).props.value).toBe('interactive');

    await runAsync(async () => {
      button(harness.view, 'Start ferret').props.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(ids()).toHaveLength(2);
    expect(ids()[1], 'the retry is the same request').toBe(ids()[0] as string);
    expect(post(harness)?.body).toMatchObject({ mode: 'interactive', model: 'opus', title: 'Port it' });
  });

  it('F13803 Start again after a failed start sends the same words as a new start, once', async () => {
    // What the daemon does: a start that fails, then, for that same request id, "that one is over".
    const failed = new Set<string>();
    let works = false;
    const harness = page({
      start: (init?: { readonly headers?: Readonly<Record<string, string>> }) => {
        const id = init?.headers?.['x-fy-request-id'] ?? '';
        if (failed.has(id))
          throw Object.assign(new Error('use a new request id'), { status: 503, code: 'start_never_ran' });
        if (works) return { id: 'second-try' };
        failed.add(id);
        throw Object.assign(new Error('Codex did not come to its prompt'), { status: 503, code: 'failed' });
      },
    });
    fill(harness);
    const submit = async (): Promise<void> => {
      await runAsync(async () => {
        button(harness.view, 'Start ferret').props.onClick();
        for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      });
    };
    const starts = () => harness.calls.filter(call => call.route === 'POST /v1/ferrets');

    await submit();
    expect(harness.view.root.findByProps({ role: 'alert' }).children.join('')).toBe('Codex did not come to its prompt');
    expect(input(harness.view, 'fy-new-ferret-prompt').props.value).toBe('Port the page');

    works = true;
    await submit();
    expect(starts()).toHaveLength(3);
    expect(starts()[2]?.headers?.['x-fy-request-id']).not.toBe(starts()[0]?.headers?.['x-fy-request-id']);
    expect(starts()[2]?.body).toEqual(starts()[0]?.body);
    expect(harness.navigated).toHaveLength(1);
    expect(harness.navigated[0]).toContain('second-try');
  });

  it('F13803 Start again pressed twice at once is one new start, with one id', async () => {
    const failed = new Set<string>();
    let works = false;
    const harness = page({
      start: (init?: { readonly headers?: Readonly<Record<string, string>> }) => {
        const id = init?.headers?.['x-fy-request-id'] ?? '';
        if (failed.has(id)) throw Object.assign(new Error('over'), { status: 503, code: 'start_never_ran' });
        if (works) return { id: 'second-try' };
        failed.add(id);
        throw Object.assign(new Error('failed'), { status: 503, code: 'failed' });
      },
    });
    fill(harness);
    const press = async (times: number): Promise<void> => {
      await runAsync(async () => {
        const { onClick } = button(harness.view, 'Start ferret').props;
        for (let time = 0; time < times; time += 1) onClick();
        for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      });
    };
    await press(1);
    works = true;
    await press(2);
    const fresh = harness.calls
      .filter(call => call.route === 'POST /v1/ferrets')
      .map(call => call.headers?.['x-fy-request-id'] ?? '')
      .filter(id => !failed.has(id));
    expect(new Set(fresh).size).toBe(1);
  });

  it('resubmits the SAME draft after a lost answer with the same request id, and a changed draft with a new one', async () => {
    const harness = page({ start: new TypeError('fetch failed') });
    fill(harness);
    // A lost answer ends in a SHA-256 of the body, which WebCrypto computes on a thread pool: no count of microtask turns
    // bounds when it lands. So wait for what the person sees instead (the form actionable again), one `act` at a time.
    const actionable = (): boolean =>
      harness.view.root
        .findAll(node => node.type === 'button' && node.children.join('') === 'Start ferret')
        .some(node => node.props.disabled === false);
    const submit = async (): Promise<void> => {
      await runAsync(async () => {
        button(harness.view, 'Start ferret').props.onClick();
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
    expect(button(harness.view, 'Start ferret').props.disabled).toBeFalse();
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
    setRuntime(harness, 'Not A Runtime!');
    change(harness.view, 'fy-new-ferret-folder', '/work/ferretry');
    change(harness.view, 'fy-new-ferret-prompt', 'Go');

    await runAsync(async () => {
      button(harness.view, 'Start ferret').props.onClick();
      await Promise.resolve();
    });

    expect(post(harness)).toBeUndefined();
    expect(harness.view.root.findByProps({ role: 'alert' })).toBeDefined();
  });

  it('goes back through onBack from "← Home", and has no Cancel of its own', () => {
    const { navigated, backed, view } = page();

    run(() => button(view, '← Home').props.onClick());

    expect(backed).toEqual(['/d/daemon%2Fa']);
    expect(navigated).toEqual([]);
    expect(view.root.findAll(node => node.type === 'button' && node.children.join('') === 'Cancel')).toEqual([]);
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
    setRuntime(harness, 'claude-a');
    change(harness.view, 'fy-new-ferret-prompt', 'Go');
    await runAsync(async () => button(harness.view, 'Start ferret').props.onClick());
    expect(post(harness)?.body).toMatchObject({ folder: '/somewhere/else' });
  });

  it('still starts when the ferret list cannot be read', async () => {
    const harness = page({ list: new Error('daemon unreachable') });
    await runAsync(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(input(harness.view, 'fy-new-ferret-folder').props.placeholder).toBe('Full path, e.g. /home/you/my-project');
    fill(harness);
    await runAsync(async () => button(harness.view, 'Start ferret').props.onClick());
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
    await runAsync(async () => button(harness.view, 'Start ferret').props.onClick());
    expect(post(harness)?.body).toMatchObject({ runtime: 'claude-a', folder: '/work/x' });
  });

  it('says which runtime a start is on, beside Start, only when nothing blocks it', () => {
    const harness = page({ panel: slot => <StubPicker account={CLAUDE} slot={slot} /> });
    const on = (): string[] =>
      harness.view.root.findAllByProps({ 'data-new-ferret-on': '' }).map(node => node.children.join(''));
    // The tiles may be below the fold: before there is a runtime, a folder and words, the blocker speaks instead.
    expect(on()).toEqual([]);
    run(() => harness.view.root.findByProps({ 'data-stub-runtime': 'claude-a' }).props.onClick());
    expect(harness.view.root.findAllByProps({ id: 'fy-new-ferret-create-blocker' })).toHaveLength(1);
    expect(on()).toEqual([]);
    change(harness.view, 'fy-new-ferret-folder', '/work/x');
    change(harness.view, 'fy-new-ferret-prompt', 'Go');
    expect(harness.view.root.findAllByProps({ id: 'fy-new-ferret-create-blocker' })).toHaveLength(0);
    expect(on()).toEqual(['On Claude A']);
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
    await runAsync(async () => button(harness.view, 'Start ferret').props.onClick());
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
    await runAsync(async () => button(harness.view, 'Start ferret').props.onClick());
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
    await runAsync(async () => button(harness.view, 'Start ferret').props.onClick());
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
      expect(button(h.view, 'Start ferret').props.disabled).toBeFalse();
      await runAsync(async () => button(h.view, 'Start ferret').props.onClick());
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
      expect(button(h.view, 'Start ferret').props.disabled).toBeFalse();
      await runAsync(async () => button(h.view, 'Start ferret').props.onClick());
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
      await runAsync(async () => button(h.view, 'Start ferret').props.onClick());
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
    await runAsync(async () => button(harness.view, 'Start ferret').props.onClick());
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

  it('says in one sentence that no runtime can run a ferret, and why Start is unavailable', () => {
    const harness = page({ panel: slot => <StubPicker account={CODEX} noAccounts slot={slot} /> });
    const text = JSON.stringify(harness.view.toJSON());
    expect(text).toContain('No runtime on this machine can run ferrets yet.');
    expect(harness.view.root.findByProps({ id: 'fy-new-ferret-create-blocker' }).children.join('')).toBe(
      'No runtime can run a ferret yet. Add a login first.',
    );
  });

  it('opens the daemon’s Logins settings, where a login is added, from the no-runtime notice', () => {
    const harness = page({ panel: slot => <StubPicker account={CODEX} noAccounts slot={slot} /> });
    run(() => button(harness.view, 'Add a login').props.onClick());
    expect(harness.navigated).toEqual(['/d/daemon%2Fa/settings/logins/logins']);
  });
});
