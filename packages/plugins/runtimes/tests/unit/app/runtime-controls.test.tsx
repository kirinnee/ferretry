import { afterEach, describe, expect, test } from 'bun:test';
import { forgetPageLines, pageSays } from '@ferretry/app/testing';
import {
  CLAUDE_EFFORT_LEVELS,
  ClaudeEffortChoices,
  claudeEffortLevels,
  codexPickerFallbackNeeded,
  effortDisplayName,
  isPromptKnownBusy,
  type RuntimeControlCommand,
  RuntimeChoiceMenu,
  RuntimeEffortControls,
  type RuntimeModelCatalogSource,
  RuntimeModelChoices,
  RuntimeModelControls,
  RuntimeReasoningChoices,
} from '../../../app/components/runtime-controls.tsx';
import type { RuntimeModelCatalog } from '../../../app/lib/runtime-models.ts';
import type { RuntimeControlApi } from '../../../app/lib/runtime-switch.ts';
import type { RuntimeSessionView } from '../../../app/lib/session-view.ts';
import { interact, mount, must, pressKey } from '../support/dom.ts';

// What came of a switch is said on the page, never in the picker.
afterEach(forgetPageLines);

interface ViewOverrides {
  readonly config?: Partial<RuntimeSessionView['config']>;
  readonly state?: Partial<RuntimeSessionView['state']>;
}

const view = (overrides: ViewOverrides = {}): RuntimeSessionView => ({
  config: { id: 's-1', harness: 'claude-code', ...overrides.config },
  state: { status: 'running', promptReady: true, ...overrides.state },
});

const claudeCatalog: RuntimeModelCatalog = {
  harness: 'claude',
  source: 'wrapper-inventory',
  choices: [
    { value: 'claude-opus-5', label: 'Opus 5', description: 'The big one', isDefault: true, reasoningEfforts: [] },
    { value: 'claude-sonnet-5', label: 'claude-sonnet-5', reasoningEfforts: [] },
  ],
};

const codexCatalog: RuntimeModelCatalog = {
  harness: 'codex',
  source: 'codex-app-server',
  choices: [
    {
      value: 'gpt-5.6',
      label: 'GPT-5.6',
      defaultReasoningEffort: 'medium',
      reasoningEfforts: [{ value: 'medium', description: 'balanced' }, { value: 'xhigh' }],
    },
  ],
};

/** A catalog source whose answer the test controls, one session at a time. */
const source = (answer: (sessionId: string) => Promise<RuntimeModelCatalog>): RuntimeModelCatalogSource => ({
  load: sessionId => answer(sessionId),
});

const resolved = (catalog: RuntimeModelCatalog): RuntimeModelCatalogSource => source(() => Promise.resolve(catalog));
const rejected = (reason: unknown): RuntimeModelCatalogSource => source(() => Promise.reject(reason));
const never = (): RuntimeModelCatalogSource => source(() => new Promise<RuntimeModelCatalog>(() => undefined));

interface Sent {
  readonly sessionId: string;
  readonly command: RuntimeControlCommand;
  readonly requestId: string;
}

const recorder = (fail?: unknown) => {
  const sent: Sent[] = [];
  return {
    sent,
    api: {
      runtime: async (sessionId: string, command: RuntimeControlCommand, requestId: string) => {
        sent.push({ sessionId, command, requestId });
        if (fail !== undefined) throw fail;
      },
    },
  };
};

let requestIds = 0;
const nextRequestId = () => `req-${++requestIds}`;

const buttonsOf = (container: HTMLElement): HTMLButtonElement[] => [...container.querySelectorAll('button')];
const byLabel = (container: HTMLElement, label: string): HTMLButtonElement =>
  must(
    buttonsOf(container).find(button => button.getAttribute('aria-label') === label),
    `a button labelled ${label}`,
  );
const byText = (container: HTMLElement, text: string): HTMLButtonElement =>
  must(
    buttonsOf(container).find(button => (button.textContent ?? '').includes(text)),
    `a button reading ${text}`,
  );
const click = (button: HTMLButtonElement) =>
  interact(() => button.dispatchEvent(new Event('click', { bubbles: true })));

describe('isPromptKnownBusy', () => {
  test('answers only for an explicit false, so an unreported prompt stays unknown', () => {
    // The one predicate the composer's chip and these sheets both read. Three
    // answers, not two: absent is a daemon that did not say, and the daemon's
    // own live pane inspection is what decides that case.
    expect(isPromptKnownBusy(view({ state: { promptReady: false } }).state)).toBe(true);
    expect(isPromptKnownBusy(view({ state: { promptReady: true } }).state)).toBe(false);
    expect(isPromptKnownBusy(view({ state: { promptReady: undefined } }).state)).toBe(false);
  });

  test("the turn watcher's turnState wins over the stale promptReady every send leaves behind", () => {
    // The shipping state after the first message: the send wrote `promptReady: false`, the turn
    // ended, and the watcher said `your-turn` — the chips must open again.
    expect(isPromptKnownBusy(view({ state: { promptReady: false, turnState: 'your-turn' } }).state)).toBe(false);
    expect(isPromptKnownBusy(view({ state: { promptReady: true, turnState: 'working' } }).state)).toBe(true);
    expect(isPromptKnownBusy(view({ state: { turnState: 'needs-input' } }).state)).toBe(true);
  });
});

describe('codexPickerFallbackNeeded', () => {
  const choice = codexCatalog.choices[0]!;
  test('offers the native picker exactly when the live catalog cannot answer', () => {
    expect(codexPickerFallbackNeeded(null, new Error('boom'))).toBe(true);
    expect(codexPickerFallbackNeeded(null, null)).toBe(false);
    expect(codexPickerFallbackNeeded({ ...codexCatalog, choices: [] }, null)).toBe(true);
    expect(codexPickerFallbackNeeded(codexCatalog, null, undefined, true)).toBe(true);
    expect(codexPickerFallbackNeeded(codexCatalog, null, choice)).toBe(false);
    expect(codexPickerFallbackNeeded(codexCatalog, null, { ...choice, reasoningEfforts: [] })).toBe(true);
    // Without `requireChoice`, a not-yet-chosen model is not a reason to fall back.
    expect(codexPickerFallbackNeeded(codexCatalog, null)).toBe(false);
  });
});

describe('effortDisplayName', () => {
  test('spells xhigh out and capitalises the rest', () => {
    expect(effortDisplayName('xhigh')).toBe('Extra high');
    expect(effortDisplayName('medium')).toBe('Medium');
  });
});

describe('RuntimeModelChoices', () => {
  test('reports a catalog failure instead of an empty list', async () => {
    const screen = await mount(
      <RuntimeModelChoices
        choices={null}
        disabled={false}
        error={new Error('catalog exploded')}
        harness="claude-code"
        onChoose={() => undefined}
      />,
    );
    expect(must(screen.container.querySelector('[role="alert"]'), 'the alert').textContent).toContain(
      'catalog exploded',
    );
    await screen.unmount();
  });

  test('shows a loading readout while the catalog is unknown', async () => {
    const screen = await mount(
      <RuntimeModelChoices
        choices={null}
        disabled={false}
        error={null}
        harness="claude-code"
        onChoose={() => undefined}
      />,
    );
    expect(screen.container.textContent).toContain('Loading account-aware model choices');
    await screen.unmount();
  });

  test('says so when the account advertises nothing', async () => {
    const screen = await mount(
      <RuntimeModelChoices
        choices={[]}
        disabled={false}
        error={null}
        harness="claude-code"
        onChoose={() => undefined}
      />,
    );
    expect(screen.container.textContent).toContain('does not advertise any in-place model choices');
    await screen.unmount();
  });

  test('renders a real list, marks current and default, and keeps a raw id as the tooltip only', async () => {
    const chosen: string[] = [];
    const screen = await mount(
      <RuntimeModelChoices
        choices={claudeCatalog.choices}
        currentModel="claude-sonnet-5"
        disabled={false}
        error={null}
        harness="claude-code"
        onChoose={choice => chosen.push(choice.value)}
        submittingModel="claude-opus-5"
      />,
    );

    // A labelled single-choice menu: the role carries the label a bare div could not.
    const list = must(screen.container.querySelector('[role="menu"]'), 'the choice list');
    expect(list.getAttribute('aria-label')).toBe('Switch claude-code model in place');
    expect(list.querySelectorAll('[role="menuitemradio"]').length).toBe(2);

    const current = byLabel(screen.container, 'Switch model in place to claude-sonnet-5, current');
    expect(current.getAttribute('aria-checked')).toBe('true');
    expect(current.getAttribute('role')).toBe('menuitemradio');
    // label === value, so there is no second name to show.
    expect(current.querySelectorAll('.mono').length).toBe(0);

    const pending = byLabel(screen.container, 'Switch model in place to Opus 5');
    expect(pending.getAttribute('aria-busy')).toBe('true');
    expect(pending.textContent).toContain('Default');
    expect(pending.textContent).toContain('The big one');
    // The raw id is on demand: never drawn beside the name, but in the row's tooltip.
    expect(pending.querySelectorAll('.mono').length).toBe(0);
    expect(pending.textContent).not.toContain('claude-opus-5');
    expect(pending.getAttribute('title')).toContain('claude-opus-5');

    await click(current);
    expect(chosen).toEqual(['claude-sonnet-5']);
    await screen.unmount();
  });

  test('tells a Codex reader the list is a first step', async () => {
    const screen = await mount(
      <RuntimeModelChoices
        choices={codexCatalog.choices}
        disabled
        error={null}
        harness="codex"
        onChoose={() => undefined}
      />,
    );
    expect(screen.container.textContent).toContain('then one of its advertised reasoning levels');
    expect(byText(screen.container, 'GPT-5.6').disabled).toBe(true);
    await screen.unmount();
  });
});

describe('RuntimeReasoningChoices', () => {
  test('refuses to render a level list a model never advertised', async () => {
    const screen = await mount(
      <RuntimeReasoningChoices
        disabled={false}
        model={{ ...codexCatalog.choices[0]!, reasoningEfforts: [] }}
        onChoose={() => undefined}
      />,
    );
    expect(must(screen.container.querySelector('[role="alert"]'), 'the alert').textContent).toContain(
      'did not advertise any supported reasoning levels',
    );
    await screen.unmount();
  });

  test('marks the current and default levels and reports the chosen one', async () => {
    const chosen: string[] = [];
    const screen = await mount(
      <RuntimeReasoningChoices
        currentEffort="xhigh"
        disabled={false}
        model={codexCatalog.choices[0]!}
        onChoose={effort => chosen.push(effort)}
        submittingEffort="medium"
      />,
    );
    const medium = byLabel(screen.container, 'Set GPT-5.6 reasoning to Medium');
    expect(medium.getAttribute('aria-busy')).toBe('true');
    expect(medium.textContent).toContain('Default');
    expect(medium.textContent).toContain('balanced');

    const current = byLabel(screen.container, 'Set GPT-5.6 reasoning to Extra high, current');
    expect(current.getAttribute('aria-checked')).toBe('true');
    expect(current.getAttribute('role')).toBe('menuitemradio');

    await click(current);
    expect(chosen).toEqual(['xhigh']);
    await screen.unmount();
  });
});

describe('ClaudeEffortChoices', () => {
  test('offers exactly the four persistable levels as real list items', async () => {
    const chosen: string[] = [];
    const screen = await mount(<ClaudeEffortChoices disabled={false} onChoose={level => chosen.push(level)} />);
    const list = must(screen.container.querySelector('[role="menu"]'), 'the level list');
    expect(list.getAttribute('aria-label')).toBe('Set Claude reasoning effort');
    expect(list.querySelectorAll('[role="menuitemradio"]').length).toBe(CLAUDE_EFFORT_LEVELS.length);
    await click(byLabel(screen.container, 'Set reasoning effort to xhigh'));
    expect(chosen).toEqual(['xhigh']);
    await screen.unmount();
  });
});

describe('RuntimeModelControls', () => {
  const props = (overrides: Partial<Parameters<typeof RuntimeModelControls>[0]> = {}) => ({
    api: recorder().api,
    canControl: true,
    catalogs: resolved(claudeCatalog),
    newRequestId: nextRequestId,
    onClose: () => undefined,
    open: true,
    view: view(),
    ...overrides,
  });

  test('refuses a finished session and never fetches a catalog for it', async () => {
    let loads = 0;
    const catalogs = source(() => {
      loads += 1;
      return Promise.resolve(claudeCatalog);
    });
    const screen = await mount(
      <RuntimeModelControls {...props({ catalogs, view: view({ state: { status: 'stopped' } }) })} />,
    );
    expect(screen.container.textContent).toContain('requires a running session');
    expect(loads).toBe(0);
    await screen.unmount();
  });

  test('refuses a read-only daemon', async () => {
    const screen = await mount(<RuntimeModelControls {...props({ canControl: false })} />);
    expect(screen.container.textContent).toContain('read-only');
    await screen.unmount();
  });

  test('warns while the pane is busy and disables every choice', async () => {
    const screen = await mount(<RuntimeModelControls {...props({ view: view({ state: { promptReady: false } }) })} />);
    expect(screen.container.textContent).toContain('Wait for an idle prompt before switching model');
    expect(byText(screen.container, 'Opus 5').disabled).toBe(true);
    await screen.unmount();
  });

  test('attempts the switch when the daemon reported no readiness at all, and surfaces its refusal', async () => {
    // ABSENT IS UNKNOWN, NOT BUSY. The shipping daemon omits `promptReady` for
    // idle sessions whose POST it then accepts after inspecting the live pane,
    // so a missing field must not pre-refuse. The pane inspection is what makes
    // deferring safe: when the pane really is mid-turn the daemon says so, and
    // that sentence is what the reader is shown.
    // Arrange
    const unknown = view({ state: { promptReady: undefined } });
    const { api, sent } = recorder({
      status: 409,
      message: 'a runtime control is available only while the harness is waiting at an idle prompt',
    });
    const screen = await mount(<RuntimeModelControls {...props({ api, view: unknown })} />);

    // Assert — nothing is pre-refused on no evidence.
    expect(unknown.state.promptReady).toBeUndefined();
    expect(screen.container.textContent).not.toContain('Wait for an idle prompt');
    expect(byText(screen.container, 'Opus 5').disabled).toBe(false);

    // Act — the attempt reaches the daemon, which is the authority on the pane.
    await click(byText(screen.container, 'Opus 5'));

    // Assert
    expect(sent).toHaveLength(1);
    expect(sent[0]?.command).toEqual({ action: 'model', model: 'claude-opus-5' });
    expect(pageSays('refused').join()).toContain('waiting at an idle prompt');
    await screen.unmount();
  });

  test('sends a Claude switch through the host adapter, with a fresh request id', async () => {
    const submitted: string[] = [];
    const { api, sent } = recorder();
    const screen = await mount(
      <RuntimeModelControls {...props({ api, onSwitchSubmitted: () => submitted.push('pending') })} />,
    );
    await click(byText(screen.container, 'Opus 5'));

    expect(submitted).toEqual(['pending']);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.sessionId).toBe('s-1');
    expect(sent[0]!.command).toEqual({ action: 'model', model: 'claude-opus-5' });
    expect(sent[0]!.requestId).toMatch(/^req-\d+$/);
    expect(pageSays('answer').join()).toContain('The bar names it as sent');
    await screen.unmount();
  });

  test('reports a failed switch and hands the host back its readout', async () => {
    const failed: string[] = [];
    const { api } = recorder({ status: 500, message: 'pane is gone' });
    const screen = await mount(
      <RuntimeModelControls {...props({ api, onSwitchFailed: () => failed.push('rolled back') })} />,
    );
    await click(byText(screen.container, 'Opus 5'));
    expect(failed).toEqual(['rolled back']);
    expect(pageSays('refused')).toEqual(['A ferret’s model was not changed: pane is gone']);
    await screen.unmount();
  });

  test('takes Codex through model then reasoning, and applies both as one command', async () => {
    const { api, sent } = recorder();
    const codex = view({ config: { harness: 'codex' }, state: { observedModel: 'gpt-5.6' } });
    const screen = await mount(
      <RuntimeModelControls {...props({ api, catalogs: resolved(codexCatalog), view: codex })} />,
    );

    await click(byText(screen.container, 'GPT-5.6'));
    expect(sent).toHaveLength(0);
    expect(screen.container.textContent).toContain('The switch stays pending until Codex reports');

    // The second step must be leavable by keyboard, so focus is moved to Back.
    expect(document.activeElement).toBe(byText(screen.container, 'Back to models'));

    await click(byLabel(screen.container, 'Set GPT-5.6 reasoning to Extra high'));
    expect(sent[0]!.command).toEqual({ action: 'model', model: 'gpt-5.6', effort: 'xhigh' });
    expect(pageSays('answer').join()).toContain('Codex confirmed gpt-5.6 · xhigh');
    await screen.unmount();
  });

  test('switches a Codex model that takes no reasoning level in one step', async () => {
    const { api, sent } = recorder();
    const kimi: RuntimeModelCatalog = {
      harness: 'codex',
      source: 'codex-app-server',
      catalog: { id: 'kimi', label: 'Kimi', customIds: false },
      choices: [{ value: 'kimi-k3', label: 'Kimi K3', tier: 'best', isDefault: true, reasoningEfforts: [] }],
    };
    const codex = view({ config: { harness: 'codex' } });
    const screen = await mount(<RuntimeModelControls {...props({ api, catalogs: resolved(kimi), view: codex })} />);

    await click(byText(screen.container, 'Kimi K3'));
    expect(sent.map(entry => entry.command)).toEqual([{ action: 'model', model: 'kimi-k3' }]);
    expect(pageSays('answer').join()).toContain('Codex confirmed kimi-k3 from its runtime settings.');
    expect(screen.container.textContent).not.toContain('Back to models');
    await screen.unmount();
  });

  test('returns to the model list from the reasoning step', async () => {
    const codex = view({ config: { harness: 'codex' } });
    const screen = await mount(<RuntimeModelControls {...props({ catalogs: resolved(codexCatalog), view: codex })} />);
    await click(byText(screen.container, 'GPT-5.6'));
    await click(byText(screen.container, 'Back to models'));
    expect(screen.container.textContent).toContain('then one of its advertised reasoning levels');
    await screen.unmount();
  });

  test('falls back to the native picker and closes the sheet once Terminal is showing', async () => {
    const { api, sent } = recorder();
    const closed: string[] = [];
    const codex = view({ config: { harness: 'codex' } });
    const screen = await mount(
      <RuntimeModelControls
        {...props({
          api,
          catalogs: resolved({ ...codexCatalog, choices: [] }),
          onClose: () => closed.push('closed'),
          onOpenTerminal: () => true,
          view: codex,
        })}
      />,
    );
    await click(byText(screen.container, 'Use native picker in Terminal'));
    expect(sent[0]!.command).toEqual({ action: 'model' });
    expect(closed).toEqual(['closed']);
    await screen.unmount();
  });

  test('claims no switch when the host could not show Terminal', async () => {
    const codex = view({ config: { harness: 'codex' } });
    const screen = await mount(
      <RuntimeModelControls
        {...props({ catalogs: resolved({ ...codexCatalog, choices: [] }), onOpenTerminal: () => false, view: codex })}
      />,
    );
    await click(byText(screen.container, 'Use native picker in Terminal'));
    expect(pageSays('answer').join()).toContain('No switch is claimed until Codex reports one');
    await screen.unmount();
  });

  test('discards a catalog whose harness does not match the session', async () => {
    const screen = await mount(<RuntimeModelControls {...props({ catalogs: resolved(codexCatalog) })} />);
    expect(must(screen.container.querySelector('[role="alert"]'), 'the mismatch alert').textContent).toContain(
      'belongs to another assistant, not Claude Code',
    );
    await screen.unmount();
  });

  test('surfaces a catalog rejection through the choice list', async () => {
    const screen = await mount(<RuntimeModelControls {...props({ catalogs: rejected(new Error('offline')) })} />);
    expect(screen.container.textContent).toContain('Account-aware model choices are unavailable: offline');
    await screen.unmount();
  });

  test('never fetches while the sheet is closed, and forgets the Codex step on close', async () => {
    let loads = 0;
    const catalogs = source(() => {
      loads += 1;
      return Promise.resolve(codexCatalog);
    });
    const codex = view({ config: { harness: 'codex' } });
    const closedProps = props({ catalogs, open: false, view: codex });
    const screen = await mount(<RuntimeModelControls {...closedProps} />);
    expect(loads).toBe(0);

    await screen.render(<RuntimeModelControls {...closedProps} open />);
    expect(loads).toBe(1);
    await click(byText(screen.container, 'GPT-5.6'));
    expect(screen.container.textContent).toContain('Back to models');

    await screen.render(<RuntimeModelControls {...closedProps} open={false} />);
    await screen.render(<RuntimeModelControls {...closedProps} open />);
    expect(screen.container.textContent).not.toContain('Back to models');
    await screen.unmount();
  });

  test('a session switch discards the previous session’s catalog and notice', async () => {
    const seen: string[] = [];
    const catalogs = source(sessionId => {
      seen.push(sessionId);
      return Promise.resolve(sessionId === 's-1' ? claudeCatalog : { ...claudeCatalog, choices: [] });
    });
    const first = props({ catalogs });
    const screen = await mount(<RuntimeModelControls {...first} />);
    await click(byText(screen.container, 'Opus 5'));
    expect(pageSays('answer').join()).toContain('Model command sent');

    await screen.render(<RuntimeModelControls {...first} view={view({ config: { id: 's-2' } })} />);
    expect(seen).toEqual(['s-1', 's-2']);
    expect(screen.container.textContent).not.toContain('Model command sent');
    expect(screen.container.textContent).toContain('does not advertise any in-place model choices');
    await screen.unmount();
  });

  test('mints its own request id when the host does not supply one', async () => {
    const { api, sent } = recorder();
    const screen = await mount(<RuntimeModelControls {...props({ api, newRequestId: undefined })} />);
    await click(byText(screen.container, 'Opus 5'));
    expect(sent[0]!.requestId).toMatch(/^[0-9a-f-]{36}$/);
    await screen.unmount();
  });

  test('reports nothing while the catalog is still in flight', async () => {
    const screen = await mount(<RuntimeModelControls {...props({ catalogs: never() })} />);
    expect(screen.container.textContent).toContain('Loading account-aware model choices');
    await screen.unmount();
  });
});

describe('RuntimeEffortControls', () => {
  const props = (overrides: Partial<Parameters<typeof RuntimeEffortControls>[0]> = {}) => ({
    api: recorder().api,
    canControl: true,
    catalogs: resolved(codexCatalog),
    newRequestId: nextRequestId,
    onClose: () => undefined,
    view: view(),
    ...overrides,
  });

  test('refuses a finished session', async () => {
    const screen = await mount(<RuntimeEffortControls {...props({ view: view({ state: { status: 'stopped' } }) })} />);
    expect(screen.container.textContent).toContain('requires a running session');
    await screen.unmount();
  });

  test('refuses a read-only daemon', async () => {
    const screen = await mount(<RuntimeEffortControls {...props({ canControl: false })} />);
    expect(screen.container.textContent).toContain('read-only');
    await screen.unmount();
  });

  test('warns while the pane is busy', async () => {
    const screen = await mount(<RuntimeEffortControls {...props({ view: view({ state: { promptReady: false } }) })} />);
    expect(screen.container.textContent).toContain('Wait for an idle prompt before changing the reasoning level');
    await screen.unmount();
  });

  test('attempts a level when the daemon reported no readiness at all', async () => {
    // The reasoning sheet answers the third state the same way the model sheet
    // does: absent is unknown, the attempt goes out, and the live pane decides.
    // Arrange
    const unknown = view({ state: { promptReady: undefined } });
    const { api, sent } = recorder();
    const screen = await mount(<RuntimeEffortControls {...props({ api, view: unknown })} />);

    // Assert
    expect(screen.container.textContent).not.toContain('Wait for an idle prompt');
    expect(byLabel(screen.container, 'Set reasoning effort to high').disabled).toBe(false);

    // Act
    await click(byLabel(screen.container, 'Set reasoning effort to high'));

    // Assert
    expect(sent[0]!.command).toEqual({ action: 'effort', effort: 'high' });
    await screen.unmount();
  });

  test('holds a level back on an explicitly busy pane rather than sending it', async () => {
    // `false` IS evidence, so this one never leaves the browser.
    // Arrange
    const { api, sent } = recorder();
    const screen = await mount(
      <RuntimeEffortControls {...props({ api, view: view({ state: { promptReady: false } }) })} />,
    );

    // Act
    await click(byLabel(screen.container, 'Set reasoning effort to high'));

    // Assert
    expect(sent).toHaveLength(0);
    expect(byLabel(screen.container, 'Set reasoning effort to high').disabled).toBe(true);
    await screen.unmount();
  });

  test('persists a Claude level and tells the host it was sent, never observed', async () => {
    const { api, sent } = recorder();
    const persisted: string[] = [];
    const screen = await mount(
      <RuntimeEffortControls {...props({ api, onClaudeEffortSent: level => persisted.push(level) })} />,
    );
    await click(byLabel(screen.container, 'Set reasoning effort to high'));
    expect(sent[0]!.command).toEqual({ action: 'effort', effort: 'high' });
    expect(persisted).toEqual(['high']);
    expect(pageSays('answer').join()).toContain('Effort set to high');
    await screen.unmount();
  });

  test('reports an ordinary Claude failure', async () => {
    const { api } = recorder(new Error('daemon said no'));
    const screen = await mount(<RuntimeEffortControls {...props({ api })} />);
    await click(byLabel(screen.container, 'Set reasoning effort to medium'));
    expect(pageSays('refused')).toEqual(['A ferret’s thinking level was not changed: daemon said no']);
    await screen.unmount();
  });

  test('reads a Claude session catalog, and offers Claude Code levels when its login has none', async () => {
    let loads = 0;
    const catalogs = source(() => {
      loads += 1;
      return Promise.resolve(claudeCatalog);
    });
    const screen = await mount(<RuntimeEffortControls {...props({ catalogs })} />);
    expect(loads).toBe(1);
    expect(byLabel(screen.container, 'Set reasoning effort to xhigh')).toBeDefined();
    await screen.unmount();
  });

  test('drives the Codex native picker for the observed model', async () => {
    const { api, sent } = recorder();
    const submitted: string[] = [];
    const codex = view({
      config: { harness: 'codex' },
      state: { observedModel: 'gpt-5.6', observedReasoningEffort: 'medium' },
    });
    const screen = await mount(
      <RuntimeEffortControls {...props({ api, onSwitchSubmitted: () => submitted.push('pending'), view: codex })} />,
    );
    await click(byLabel(screen.container, 'Set GPT-5.6 reasoning to Extra high'));
    expect(submitted).toEqual(['pending']);
    expect(sent[0]!.command).toEqual({ action: 'model', model: 'gpt-5.6', effort: 'xhigh' });
    expect(pageSays('answer').join()).toContain('Codex confirmed gpt-5.6 · xhigh');
    await screen.unmount();
  });

  test('rolls the host readout back when a Codex switch fails', async () => {
    const failed: string[] = [];
    const { api } = recorder({ status: 503, message: 'app-server down' });
    const codex = view({ config: { harness: 'codex' }, state: { observedModel: 'gpt-5.6' } });
    const screen = await mount(
      <RuntimeEffortControls {...props({ api, onSwitchFailed: () => failed.push('rolled back'), view: codex })} />,
    );
    await click(byLabel(screen.container, 'Set GPT-5.6 reasoning to Medium'));
    expect(failed).toEqual(['rolled back']);
    expect(pageSays('refused').join()).toContain('app-server down');
    await screen.unmount();
  });

  test('says the observed model left the catalog rather than guessing a level', async () => {
    const codex = view({ config: { harness: 'codex' }, state: { observedModel: 'gpt-4' } });
    const screen = await mount(<RuntimeEffortControls {...props({ view: codex })} />);
    expect(screen.container.textContent).toContain('The running model (gpt-4) is not in this account');
    await screen.unmount();
  });

  test('names the missing model when neither the daemon nor the launch reported one', async () => {
    const codex = view({ config: { harness: 'codex', modelHint: undefined } });
    const screen = await mount(<RuntimeEffortControls {...props({ view: codex })} />);
    expect(screen.container.textContent).toContain('The running model (unknown)');
    await screen.unmount();
  });

  test('offers the launched model levels, checking the launch level, before Codex reports either', async () => {
    const codex = view({ config: { harness: 'codex', model: 'gpt-5.6', launchReasoningEffort: 'xhigh' } });
    const screen = await mount(<RuntimeEffortControls {...props({ view: codex })} />);
    await interact(() => undefined);
    expect(byLabel(screen.container, 'Set GPT-5.6 reasoning to Extra high, current').getAttribute('aria-checked')).toBe(
      'true',
    );
    await screen.unmount();
  });

  test('shows a loading readout for a Codex catalog still in flight', async () => {
    const codex = view({ config: { harness: 'codex' } });
    const screen = await mount(<RuntimeEffortControls {...props({ catalogs: never(), view: codex })} />);
    expect(screen.container.textContent).toContain('Loading account-aware reasoning choices');
    await screen.unmount();
  });

  test('reports a Codex catalog failure and offers the Terminal fallback', async () => {
    const { api, sent } = recorder();
    const closed: string[] = [];
    const codex = view({ config: { harness: 'codex' } });
    const screen = await mount(
      <RuntimeEffortControls
        {...props({
          api,
          catalogs: rejected(new Error('no app-server')),
          onClose: () => closed.push('closed'),
          onOpenTerminal: () => true,
          view: codex,
        })}
      />,
    );
    expect(screen.container.textContent).toContain('Account-aware reasoning choices are unavailable: no app-server');
    await click(byText(screen.container, 'Use native picker in Terminal'));
    expect(sent[0]!.command).toEqual({ action: 'model' });
    expect(closed).toEqual(['closed']);
    await screen.unmount();
  });

  test('claims no Codex switch when Terminal could not be shown', async () => {
    const codex = view({ config: { harness: 'codex' } });
    const screen = await mount(
      <RuntimeEffortControls
        {...props({ catalogs: rejected(new Error('no app-server')), onOpenTerminal: () => false, view: codex })}
      />,
    );
    await click(byText(screen.container, 'Use native picker in Terminal'));
    expect(pageSays('answer').join()).toContain('No switch is claimed until Codex reports one');
    await screen.unmount();
  });

  test('reports a failed fallback', async () => {
    const codex = view({ config: { harness: 'codex' } });
    const catalogs = rejected(new Error('no app-server'));
    const failing = await mount(
      <RuntimeEffortControls {...props({ api: recorder(new Error('picker refused')).api, catalogs, view: codex })} />,
    );
    await click(byText(failing.container, 'Use native picker in Terminal'));
    expect(pageSays('refused').join()).toContain('picker refused');
    await failing.unmount();
  });

  test('mints its own request id when the host does not supply one', async () => {
    const { api, sent } = recorder();
    const screen = await mount(<RuntimeEffortControls {...props({ api, newRequestId: undefined })} />);
    await click(byLabel(screen.container, 'Set reasoning effort to low'));
    expect(sent[0]!.requestId).toMatch(/^[0-9a-f-]{36}$/);
    await screen.unmount();
  });

  test('a refusal that arrives after the picker was shut is said on the page all the same', async () => {
    let refuse: (reason: Error) => void = () => undefined;
    const api = { runtime: () => new Promise<never>((_, reject) => (refuse = reject)) } as unknown as RuntimeControlApi;
    const screen = await mount(<RuntimeEffortControls {...props({ api })} />);
    await click(byLabel(screen.container, 'Set reasoning effort to high'));
    await screen.unmount();
    refuse(new Error('daemon said no'));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(pageSays('refused')).toEqual(['A ferret’s thinking level was not changed: daemon said no']);
  });
});

describe('RuntimeChoiceMenu', () => {
  const items = (chosen: string[]) =>
    ['low', 'medium', 'high'].map(value => ({
      key: value,
      label: effortDisplayName(value),
      ariaLabel: `Pick ${value}`,
      checked: value === 'medium',
      ...(value === 'high' ? { description: 'Thinks the longest' } : {}),
      onSelect: () => chosen.push(value),
    }));
  const radios = (container: HTMLElement) => [
    ...container.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'),
  ];

  test('checks the value in force, carries descriptions, and lands focus on the checked choice', async () => {
    const screen = await mount(
      <RuntimeChoiceMenu ariaLabel="Pick a level" disabled={false} items={items([])} presentation="popover" />,
    );
    const menu = must(screen.container.querySelector('[role="menu"]'), 'the menu');
    expect(menu.getAttribute('aria-label')).toBe('Pick a level');
    expect(radios(screen.container).map(radio => radio.getAttribute('aria-checked'))).toEqual([
      'false',
      'true',
      'false',
    ]);
    expect(radios(screen.container).map(radio => radio.tabIndex)).toEqual([-1, 0, -1]);
    expect(document.activeElement).toBe(must(radios(screen.container)[1], 'the checked choice'));
    expect(radios(screen.container)[2]!.textContent).toContain('Thinks the longest');
    expect(radios(screen.container)[2]!.getAttribute('title')).toBe('Thinks the longest');
    // A pointer-sized row in the popover, not the 44px thumb floor of the sheet.
    expect(radios(screen.container)[0]!.className).toContain('kt-menu-item');
    expect(radios(screen.container)[0]!.className).not.toContain('[--menu-item-h:44px]');
    await screen.unmount();
  });

  test('moves with the arrow keys, Home and End, wrapping at the ends, and chooses on Enter or Space', async () => {
    const chosen: string[] = [];
    const screen = await mount(<RuntimeChoiceMenu ariaLabel="Pick" disabled={false} items={items(chosen)} />);
    const [low, medium, high] = radios(screen.container) as [HTMLButtonElement, HTMLButtonElement, HTMLButtonElement];
    expect(low.className).toContain('[--menu-item-h:44px]');

    await interact(() => pressKey(medium, 'ArrowDown'));
    expect(document.activeElement).toBe(high);
    expect(high.tabIndex).toBe(0);
    await interact(() => pressKey(high, 'ArrowDown'));
    expect(document.activeElement).toBe(low);
    await interact(() => pressKey(low, 'ArrowUp'));
    expect(document.activeElement).toBe(high);
    await interact(() => pressKey(high, 'ArrowUp'));
    expect(document.activeElement).toBe(medium);
    await interact(() => pressKey(medium, 'Home'));
    expect(document.activeElement).toBe(low);
    await interact(() => pressKey(low, 'End'));
    expect(document.activeElement).toBe(high);
    await interact(() => pressKey(high, 'Tab'));
    expect(document.activeElement).toBe(high);

    await interact(() => pressKey(high, 'Enter'));
    await interact(() => pressKey(high, ' '));
    expect(chosen).toEqual(['high', 'high']);
    await screen.unmount();
  });

  test('starts from the ends when focus is not on a choice, and does nothing when every choice is disabled', async () => {
    const chosen: string[] = [];
    const screen = await mount(<RuntimeChoiceMenu ariaLabel="Pick" disabled={false} items={items(chosen)} />);
    const menu = must(screen.container.querySelector<HTMLElement>('[role="menu"]'), 'the menu');
    const [low, , high] = radios(screen.container) as [HTMLButtonElement, HTMLButtonElement, HTMLButtonElement];
    (document.activeElement as HTMLElement | null)?.blur();
    await interact(() => pressKey(menu, 'ArrowDown'));
    expect(document.activeElement).toBe(low);
    (document.activeElement as HTMLElement | null)?.blur();
    await interact(() => pressKey(menu, 'ArrowUp'));
    expect(document.activeElement).toBe(high);

    await screen.render(<RuntimeChoiceMenu ariaLabel="Pick" disabled items={items(chosen)} />);
    await interact(() => pressKey(menu, 'Enter'));
    await interact(() => pressKey(menu, 'ArrowDown'));
    expect(chosen).toEqual([]);
    await screen.unmount();
  });

  test('puts the tab stop on the first choice when nothing is in force', async () => {
    const unchecked = items([]).map(item => ({ ...item, checked: false }));
    const screen = await mount(<RuntimeChoiceMenu ariaLabel="Pick" disabled={false} items={unchecked} />);
    expect(radios(screen.container).map(radio => radio.tabIndex)).toEqual([0, -1, -1]);
    await screen.unmount();
  });
});

describe('popover presentation', () => {
  const base = {
    api: recorder().api,
    canControl: true,
    catalogs: resolved(claudeCatalog),
    newRequestId: nextRequestId,
    onClose: () => undefined,
    presentation: 'popover' as const,
    view: view(),
  };

  test('the model popover drops the heading and prose but keeps the checked choices', async () => {
    const screen = await mount(
      <RuntimeModelControls {...base} open view={view({ state: { observedModel: 'claude-opus-5' } })} />,
    );
    await interact(() => undefined);
    expect(screen.container.querySelector('h3')).toBeNull();
    expect(screen.container.textContent).not.toContain('Only this account’s advertised Claude choices');
    const current = byLabel(screen.container, 'Switch model in place to Opus 5, current');
    expect(current.getAttribute('aria-checked')).toBe('true');
    expect(current.textContent).toContain('The big one');
    await screen.unmount();
  });

  test('checks the launched model before the harness has reported one', async () => {
    const launched = view({ config: { model: 'claude-sonnet-5' }, state: { observedModel: undefined } });
    const screen = await mount(<RuntimeModelControls {...base} open view={launched} />);
    await interact(() => undefined);
    expect(
      byLabel(screen.container, 'Switch model in place to claude-sonnet-5, current').getAttribute('aria-checked'),
    ).toBe('true');
    await screen.unmount();
  });

  test('the Codex reasoning step in a popover drops its explanation', async () => {
    const codex = view({ config: { harness: 'codex' }, state: { observedModel: 'gpt-5.6' } });
    const screen = await mount(<RuntimeModelControls {...base} catalogs={resolved(codexCatalog)} open view={codex} />);
    await interact(() => undefined);
    await click(byText(screen.container, 'GPT-5.6'));
    expect(screen.container.textContent).toContain('Back to models');
    expect(screen.container.textContent).not.toContain('The switch stays pending until Codex reports');
    await screen.unmount();
  });

  test('the Claude effort popover checks the level in force and says it persists in one line', async () => {
    const screen = await mount(<RuntimeEffortControls {...base} claudeEffort="high" />);
    expect(screen.container.querySelector('h3')).toBeNull();
    expect(screen.container.textContent).toContain(
      'The thinking level is also saved as this account’s default for new sessions.',
    );
    expect(screen.container.textContent).not.toContain('Claude does not echo the level back');
    expect(byLabel(screen.container, 'Set reasoning effort to high').getAttribute('aria-checked')).toBe('true');
    expect(byLabel(screen.container, 'Set reasoning effort to low').getAttribute('aria-checked')).toBe('false');
    expect(document.activeElement).toBe(byLabel(screen.container, 'Set reasoning effort to high'));
    await screen.unmount();
  });

  test('the Codex effort popover lists the running model levels without the explanation', async () => {
    const codex = view({
      config: { harness: 'codex' },
      state: { observedModel: 'gpt-5.6', observedReasoningEffort: 'xhigh' },
    });
    const screen = await mount(<RuntimeEffortControls {...base} catalogs={resolved(codexCatalog)} view={codex} />);
    await interact(() => undefined);
    expect(screen.container.textContent).not.toContain('The switch stays pending until Codex reports');
    expect(byLabel(screen.container, 'Set GPT-5.6 reasoning to Extra high, current').getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(byLabel(screen.container, 'Set GPT-5.6 reasoning to Medium').textContent).toContain('balanced');
    await screen.unmount();
  });
});

/** A GLM login's catalog (docs/model-catalog.md): tiers, a context window, efforts per model, no custom ids. */
const glmCatalog: RuntimeModelCatalog = {
  harness: 'claude',
  source: 'wrapper-inventory',
  catalog: { id: 'zai', label: 'GLM / Z.ai', customIds: false },
  choices: [
    {
      value: 'glm-5.3-flash',
      label: 'GLM-5.3-Flash',
      tier: 'fast',
      context: 1_000_000,
      reasoningEfforts: [],
    },
    {
      value: 'glm-5.3',
      label: 'GLM-5.3',
      tier: 'best',
      context: 1_000_000,
      isDefault: true,
      reasoningEfforts: [{ value: 'low' }, { value: 'high' }, { value: 'max' }],
      defaultReasoningEffort: 'max',
    },
  ],
};

const typeInto = (field: HTMLInputElement, value: string) =>
  interact(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });

describe('pickers on a login with a model catalog', () => {
  const modelProps = (overrides: Partial<Parameters<typeof RuntimeModelControls>[0]> = {}) => ({
    api: recorder().api,
    canControl: true,
    catalogs: resolved(glmCatalog),
    newRequestId: nextRequestId,
    onClose: () => undefined,
    open: true,
    view: view({ config: { harness: 'claude-code', model: 'glm-5.3' } }),
    ...overrides,
  });

  test('groups the models by tier, most capable first, with the context window under each', async () => {
    const screen = await mount(<RuntimeModelControls {...modelProps()} />);
    const groups = [...screen.container.querySelectorAll('fieldset')].map(group => group.getAttribute('aria-label'));
    expect(groups).toEqual(['Most capable', 'Fast']);
    expect(screen.container.textContent).toContain('1M context');
    expect(screen.container.textContent).not.toContain('Custom id…');
    await screen.unmount();
  });

  test('switches to a custom id the person types, and refuses one a pane could not take', async () => {
    const { api, sent } = recorder();
    const open = { ...glmCatalog, catalog: { id: 'openrouter', label: 'OpenRouter', customIds: true } };
    const screen = await mount(<RuntimeModelControls {...modelProps({ api, catalogs: resolved(open) })} />);
    await click(byText(screen.container, 'Custom id…'));
    const field = must(
      screen.container.querySelector<HTMLInputElement>('input[aria-label="Custom model id"]'),
      'the custom id box',
    );
    await typeInto(field, 'two words');
    expect(screen.container.textContent).toContain('One word');
    expect(byText(screen.container, 'Switch').disabled).toBe(true);
    await typeInto(field, '~openai/gpt-sol-latest');
    await interact(() => field.form?.requestSubmit());
    expect(sent[0]!.command).toEqual({ action: 'model', model: '~openai/gpt-sol-latest' });
    await screen.unmount();
  });

  const effortProps = (overrides: Partial<Parameters<typeof RuntimeEffortControls>[0]> = {}) => ({
    api: recorder().api,
    canControl: true,
    catalogs: resolved(glmCatalog),
    newRequestId: nextRequestId,
    onClose: () => undefined,
    view: view(),
    ...overrides,
  });

  test('offers only the efforts the model in force takes, and says max is for this session', async () => {
    const { api, sent } = recorder();
    const screen = await mount(
      <RuntimeEffortControls
        {...effortProps({ api, view: view({ config: { harness: 'claude-code', model: 'glm-5.3' } }) })}
      />,
    );
    await interact(() => undefined);
    expect(byLabel(screen.container, 'Set reasoning effort to max')).toBeDefined();
    expect(
      buttonsOf(screen.container).some(button => button.getAttribute('aria-label') === 'Set reasoning effort to xhigh'),
    ).toBe(false);
    await click(byLabel(screen.container, 'Set reasoning effort to max'));
    expect(sent[0]!.command).toEqual({ action: 'effort', effort: 'max' });
    expect(pageSays('answer').join()).toContain('for this session');
    await screen.unmount();
  });

  test('says a model that takes no effort has nothing to set', async () => {
    const screen = await mount(
      <RuntimeEffortControls
        {...effortProps({ view: view({ config: { harness: 'claude-code', model: 'glm-5.3-flash' } }) })}
      />,
    );
    await interact(() => undefined);
    expect(screen.container.textContent).toContain('GLM-5.3-Flash takes no reasoning effort');
    await screen.unmount();
  });

  test('falls back to Claude Code’s own levels for a model its catalog does not list, and before it answers', () => {
    expect(claudeEffortLevels(glmCatalog, 'something-else')).toEqual(CLAUDE_EFFORT_LEVELS);
    expect(claudeEffortLevels(null, 'glm-5.3')).toEqual(CLAUDE_EFFORT_LEVELS);
    expect(claudeEffortLevels(glmCatalog, 'glm-5.3')).toEqual(['low', 'high', 'max']);
  });
});
