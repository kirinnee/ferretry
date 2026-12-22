/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { installManualClock, type ManualClock } from '@ferretry/app/testing';
import { act, createElement } from 'react';
import type { Root } from 'react-dom/client';
import app from '../../app/index.ts';
import manifest from '../../manifest.ts';
import { ABSENT_VIEW } from '../../contract/testing/index.ts';
import type { HarnessCliView } from '../../contract/index.ts';
import { createRoot } from '../support/dom.ts';
import { type StepHarness, stepHarness } from '@ferretry/plugin-onboarding/contract/testing';

const mounted: Root[] = [];
let clock: ManualClock | undefined;
beforeEach(() => {
  clock = installManualClock();
});
afterEach(() => {
  clock?.restore();
  clock = undefined;
});
afterEach(async () => {
  await act(async () => {
    for (const root of mounted.splice(0)) root.unmount();
  });
});

const FOUND: HarnessCliView = {
  ...ABSENT_VIEW,
  location: { state: 'located', path: '/fixture/bin/codex', rule: 'inherited environment', declaredBy: 'PATH' },
  installed: { state: 'ok', version: '0.140.0' },
};
const SCAN_MISSING = {
  machine: 'fixture',
  format: 'none',
  tools: [
    { harness: 'claude-code', label: 'Claude Code', installed: true },
    {
      harness: 'codex',
      label: 'Codex',
      installed: false,
      install: { kind: 'runnable', command: 'npm install -g @openai/codex' },
    },
  ],
  harnesses: [],
  runtimes: [],
  updates: [],
  duplicates: [],
  notes: [],
  importing: { available: true },
};

type Call = { readonly route: string; readonly options?: { readonly body?: unknown } };
type Answer = (route: string, options?: Call['options']) => unknown;

/** The Codex half's `step-<id>` panel, mounted for one step with the harness as its host. */
async function mount(step: string, harness: StepHarness, answer: Answer) {
  const calls: Call[] = [];
  const half = app.build?.({
    manifest,
    client: {
      call: async (route: string, options?: Call['options']) => {
        calls.push({ route, ...(options === undefined ? {} : { options }) });
        const value = answer(route, options);
        if (value instanceof Error) throw value;
        return value;
      },
      subscribe: () => () => {},
    },
  } as never);
  const Panel = half?.panels?.[`step-${step}`];
  if (Panel === undefined) throw new Error('missing the step panel');
  const container = document.createElement('div');
  const root = createRoot(container);
  mounted.push(root);
  await act(async () => {
    root.render(createElement(Panel as never, { subject: `codex.${step}`, step: harness.host }));
  });
  await act(async () => {});
  return { container, calls };
}
const press = async (container: HTMLElement, selector: string) => {
  const button = container.querySelector<HTMLButtonElement>(selector);
  expect(button).not.toBeNull();
  await act(async () => {
    button?.click();
  });
  await act(async () => {});
};

describe('the declared steps', () => {
  test('the Codex segment is one daemon step, order 40, in the group "Codex"', () => {
    const steps: readonly { id: string; order: number; group?: string; side?: string }[] = manifest.onboarding ?? [];
    expect(steps.map(step => step.order)).toEqual([40]);
    expect(steps.every(step => step.group === 'Codex' && (step.side ?? 'daemon') === 'daemon')).toBe(true);
    expect(steps.map(step => step.id)).toEqual(['installed']);
  });
});

describe('installed', () => {
  test('is skipped when Codex is found, and draws nothing', async () => {
    const harness = stepHarness();
    const { container } = await mount('installed', harness, () => FOUND);
    expect(harness.decision).toBe('skipped');
    expect(harness.skippedWhy).toBe('not-needed');
    expect(container.textContent).toBe('');
  });

  test('shows the exact command first, and Install runs only that, busy while it does', async () => {
    const harness = stepHarness();
    let installed = false;
    const { container, calls } = await mount('installed', harness, route => {
      if (route === 'GET /v1/codex/update') return installed ? FOUND : ABSENT_VIEW;
      if (route === 'GET /v1/runtimes/setup/scan') return SCAN_MISSING;
      installed = true;
      return {
        outcomes: [
          {
            harness: 'codex',
            outcome: 'installed',
            command: 'npm install -g @openai/codex',
            output: ['added 1 package'],
          },
        ],
      };
    });
    expect(harness.decision).toBe('shown');
    expect(container.querySelector('[data-install-command]')?.textContent).toBe('npm install -g @openai/codex');
    expect(calls.some(call => call.route.startsWith('POST'))).toBe(false);
    await press(container, '[data-install-run]');
    const install = calls.find(call => call.route === 'POST /v1/runtimes/machine/tools/install');
    // The request is bound to the plan on the screen: the daemon compares this command with its own before it spawns.
    expect(install?.options?.body).toEqual({
      harnesses: ['codex'],
      shown: [{ harness: 'codex', command: 'npm install -g @openai/codex' }],
    });
    expect(
      harness.calls.filter(call => call.kind === 'busy').map(call => (call.kind === 'busy' ? call.label : '')),
    ).toEqual(['Install Codex to continue', 'Installing Codex…', null, null]);
    expect(harness.count('done')).toBe(1);
    expect(container.textContent).toContain('0.140.0 is installed');
  });

  test('a failed install says why and keeps the command to run by hand', async () => {
    const harness = stepHarness();
    const { container } = await mount('installed', harness, route =>
      route === 'GET /v1/codex/update'
        ? ABSENT_VIEW
        : route === 'GET /v1/runtimes/setup/scan'
          ? SCAN_MISSING
          : {
              outcomes: [
                {
                  harness: 'codex',
                  outcome: 'failed',
                  cause: 'needs-admin',
                  reason: 'It needs admin rights.',
                  manualCommand: 'sudo npm i -g @openai/codex',
                  output: [],
                },
              ],
            },
    );
    await press(container, '[data-install-run]');
    expect(container.querySelector('[data-install-note]')?.textContent).toContain('sudo npm i -g @openai/codex');
    expect(harness.count('done')).toBe(0);
  });

  test('with no package manager there is no Install button, only the command and a recheck', async () => {
    const harness = stepHarness();
    const scan = {
      ...SCAN_MISSING,
      tools: [
        {
          harness: 'codex',
          label: 'Codex',
          installed: false,
          install: { kind: 'no-package-manager', reason: 'No npm here.', manualCommand: 'brew install codex' },
        },
      ],
    };
    const { container } = await mount('installed', harness, route =>
      route === 'GET /v1/codex/update' ? ABSENT_VIEW : scan,
    );
    expect(container.querySelector('[data-install-run]')).toBeNull();
    expect(container.querySelector('[data-install-command]')?.textContent).toBe('brew install codex');
    expect(container.querySelector('[data-install-recheck]')).not.toBeNull();
  });

  test('"Check again" asks the daemon for a fresh scan (past its lookup cache); opening the page does not', async () => {
    const harness = stepHarness();
    const manual = {
      ...SCAN_MISSING,
      tools: [
        {
          harness: 'codex',
          label: 'Codex',
          installed: false,
          install: { kind: 'no-package-manager', reason: 'No npm here.', manualCommand: 'brew install codex' },
        },
      ],
    };
    const { container, calls } = await mount('installed', harness, route =>
      route === 'GET /v1/codex/update' ? ABSENT_VIEW : manual,
    );
    const scanQueries = () =>
      calls
        .filter(call => call.route === 'GET /v1/runtimes/setup/scan')
        .map(call => (call.options as { query?: unknown } | undefined)?.query);
    expect(scanQueries()).toEqual([undefined]);

    await press(container, '[data-install-recheck]');

    expect(scanQueries().at(-1)).toEqual({ fresh: '1' });
  });
});

describe('waiting actions (B5-24)', () => {
  const pending = async (container: HTMLElement, selector: string): Promise<void> => {
    const button = container.querySelector<HTMLButtonElement>(selector);
    if (button === null) throw new Error(`missing ${selector}`);
    await act(async () => {
      button.click();
      button.click();
    });
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-busy')).toBe('true');
    await act(async () => {
      clock?.advance(175);
    });
    expect(button.querySelector('[data-spinner]') !== null).toBe(true);
  };
  for (const fails of [false, true]) {
    test(`install sends once, shows a spinner and stops on ${fails ? 'failure' : 'success'}`, async () => {
      const held = Promise.withResolvers<unknown>();
      let found = false;
      const harness = stepHarness();
      const { container, calls } = await mount('installed', harness, route => {
        if (route === 'GET /v1/codex/update') return found ? FOUND : ABSENT_VIEW;
        if (route === 'GET /v1/runtimes/setup/scan') return SCAN_MISSING;
        return held.promise;
      });
      await pending(container, '[data-install-run]');
      expect(calls.filter(call => call.route.startsWith('POST'))).toHaveLength(1);
      await act(async () => {
        found = !fails;
        if (fails) held.reject(new Error('The machine refused the install.'));
        else
          held.resolve({
            outcomes: [{ harness: 'codex', outcome: 'installed', command: 'npm install -g @openai/codex', output: [] }],
          });
      });
      expect(container.querySelector('[data-spinner]') === null).toBe(true);
      expect(harness.count('done')).toBe(fails ? 0 : 1);
      expect(container.textContent).toContain(fails ? 'The machine refused the install.' : 'is installed');
      if (fails) expect(container.querySelector<HTMLButtonElement>('[data-install-run]')?.disabled).toBe(false);
    });

    test(`check again sends once, shows a spinner and stops on ${fails ? 'failure' : 'success'}`, async () => {
      const held = Promise.withResolvers<unknown>();
      let reads = 0;
      const harness = stepHarness();
      const manual = {
        ...SCAN_MISSING,
        tools: [
          {
            harness: 'codex',
            label: 'Codex',
            installed: false,
            install: { kind: 'no-package-manager', reason: 'No package manager.', manualCommand: 'fake-install' },
          },
        ],
      };
      const { container, calls } = await mount('installed', harness, route => {
        if (route === 'GET /v1/codex/update') return reads++ === 0 ? ABSENT_VIEW : held.promise;
        return manual;
      });
      await pending(container, '[data-install-recheck]');
      expect(calls.filter(call => call.route === 'GET /v1/codex/update')).toHaveLength(2);
      await act(async () => {
        if (fails) held.reject(new Error('The machine refused the check.'));
        else held.resolve(FOUND);
      });
      expect(container.querySelector('[data-spinner]') === null).toBe(true);
      expect(harness.count('done')).toBe(fails ? 0 : 1);
      expect(container.textContent).toContain(fails ? 'The machine refused the check.' : 'is installed');
      if (fails) expect(container.querySelector<HTMLButtonElement>('[data-install-recheck]')?.disabled).toBe(false);
    });
  }
});

describe('the panel', () => {
  test('every declared step has a page, so none is left to hang the flow', () => {
    const half = app.build?.({ manifest, client: { call: async () => ({}), subscribe: () => () => {} } } as never);
    for (const step of manifest.onboarding ?? []) expect(half?.panels?.[`step-${step.id}`]).toBeDefined();
  });

  test("another plugin's step draws nothing and asks nothing", async () => {
    const harness = stepHarness();
    const calls: string[] = [];
    const half = app.build?.({
      manifest,
      client: { call: async (route: string) => void calls.push(route), subscribe: () => () => {} },
    } as never);
    const Panel = half?.panels?.['step-installed'];
    const container = document.createElement('div');
    const root = createRoot(container);
    mounted.push(root);
    await act(async () => {
      root.render(createElement(Panel as never, { subject: 'claude-code.installed', step: harness.host }));
    });
    expect(container.textContent).toBe('');
    expect(harness.calls).toEqual([]);
    expect(calls).toEqual([]);
  });
});

describe('installed: the press is bound to the plan on the screen', () => {
  const REFUSAL =
    'the install command for Codex is not the one that was shown (it is now: brew install --cask codex); nothing was run. Look at it, then press Install again';
  const scanWith = (command: string) => ({
    ...SCAN_MISSING,
    tools: [{ harness: 'codex', label: 'Codex', installed: false, install: { kind: 'runnable', command } }],
  });

  test('a refusal because the plan changed shows the new command for a fresh press, and installs nothing', async () => {
    const harness = stepHarness();
    let command = 'npm install -g @openai/codex';
    const { container, calls } = await mount('installed', harness, route => {
      if (route === 'GET /v1/codex/update') return ABSENT_VIEW;
      if (route === 'GET /v1/runtimes/setup/scan') return scanWith(command);
      // The machine gained Homebrew between the look and the press.
      command = 'brew install --cask codex';
      return new Error(REFUSAL);
    });
    expect(container.querySelector('[data-install-command]')?.textContent).toBe('npm install -g @openai/codex');
    await press(container, '[data-install-run]');
    const installs = calls.filter(call => call.route === 'POST /v1/runtimes/machine/tools/install');
    expect(installs.map(call => call.options?.body)).toEqual([
      { harnesses: ['codex'], shown: [{ harness: 'codex', command: 'npm install -g @openai/codex' }] },
    ]);
    expect(container.querySelector('[data-install-command]')?.textContent).toBe('brew install --cask codex');
    expect(container.querySelector('[data-install-note]')?.textContent).toContain('nothing was run');
    expect(harness.count('done')).toBe(0);
    // The fresh press sends the NEW command, so what runs is what is now on the screen.
    command = 'brew install --cask codex';
    await press(container, '[data-install-run]');
    const second = calls.filter(call => call.route === 'POST /v1/runtimes/machine/tools/install')[1];
    expect(second?.options?.body).toEqual({
      harnesses: ['codex'],
      shown: [{ harness: 'codex', command: 'brew install --cask codex' }],
    });
  });

  test('any other failure keeps the shown plan and says what went wrong', async () => {
    const harness = stepHarness();
    const { container } = await mount('installed', harness, route => {
      if (route === 'GET /v1/codex/update') return ABSENT_VIEW;
      if (route === 'GET /v1/runtimes/setup/scan') return scanWith('npm install -g @openai/codex');
      return new Error('an install is already running on this machine; wait for it to finish');
    });
    await press(container, '[data-install-run]');
    expect(container.querySelector('[data-install-command]')?.textContent).toBe('npm install -g @openai/codex');
    expect(container.querySelector('[data-install-note]')?.textContent).toContain('already running');
    expect(container.querySelector('[data-install-run]')).not.toBeNull();
  });
});

describe('no step is recorded as done without its page', () => {
  const ALL = (manifest.onboarding ?? []).map(step => step.id);

  for (const id of ALL) {
    test(`${id}: mounting it under the host never calls done (a skip or a page decides, not the plumbing)`, async () => {
      const harness = stepHarness();
      await mount(id, harness, route =>
        route === 'GET /v1/codex/update'
          ? ABSENT_VIEW
          : route === 'GET /v1/runtimes/setup/scan'
            ? SCAN_MISSING
            : route === 'GET /v1/logins'
              ? { format: 1, machine: 'fixture', logins: [] }
              : { path: 'harness-codex.yaml', exists: true, text: '', etag: 'e1' },
      );
      expect(harness.count('done')).toBe(0);
      expect(harness.decision).not.toBe('undecided');
    });
  }

  test('with Codex missing, the install page is the one shown', async () => {
    const shown: string[] = [];
    for (const id of ALL) {
      const harness = stepHarness();
      await mount(id, harness, route =>
        route === 'GET /v1/codex/update'
          ? ABSENT_VIEW
          : route === 'GET /v1/runtimes/setup/scan'
            ? SCAN_MISSING
            : route === 'GET /v1/logins'
              ? { format: 1, machine: 'fixture', logins: [] }
              : { path: 'harness-codex.yaml', exists: true, text: '', etag: 'e1' },
      );
      if (harness.decision === 'shown') shown.push(id);
    }
    expect(shown).toEqual(['installed']);
  });
});
