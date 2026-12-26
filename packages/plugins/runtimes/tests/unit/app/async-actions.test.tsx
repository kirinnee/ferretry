import { afterEach, describe, expect, it } from 'bun:test';
import type { DaemonReach } from '@ferretry/app';
import type { ComponentType } from 'react';
import { RuntimeEffortControls, RuntimeModelControls } from '../../../app/components/runtime-controls.tsx';
import { InstallHarness } from '../../../app/features/fleet/runtimes/install-harness.tsx';
import { CopySettings } from '../../../app/features/fleet/setup/copy-settings.tsx';
import { useAccountChanges } from '../../../app/features/fleet/shell/apply-change-panel.tsx';
import { DisableSwitch } from '../../../app/features/fleet/shell/disable-switch.tsx';
import { YourSetup } from '../../../app/features/import-kit/your-setup-page.tsx';
import { ImportStep } from '../../../app/features/import-wizard/import-step.tsx';
import type { LiveRuntimesClient } from '../../../app/lib/client.ts';
import { createMissingToolPanel } from '../../../app/views/missing-tool.tsx';
import { CLONE_REVIEW_STALE } from '../../../contract/index.ts';
import { forgetPageLines, installManualClock, type ManualClock, pageSays } from '@ferretry/app/testing';
import { interact, type Mounted, mount, must } from '../support/dom.ts';
import { type Call, machine, scripted, stagedFrom } from './features/fleet/account-support.ts';
import { scanOf, UPDATE_OK } from './features/import-wizard/scans.ts';

const mounted: Mounted[] = [];
/** The busy spinner is held back by a timer; this clock is what the test moves, so nothing waits for real. */
let clock: ManualClock | null = null;
afterEach(async () => {
  forgetPageLines();
  clock?.restore();
  clock = null;
  for (const view of mounted.splice(0)) await view.unmount();
  window.history.replaceState(null, '', '/');
});
const open: typeof mount = async node => {
  const view = await mount(node);
  mounted.push(view);
  return view;
};
const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setImmediate(resolve));
  });
};
const button = (root: ParentNode, selector: string): HTMLButtonElement =>
  must(root.querySelector<HTMLButtonElement>(selector), selector);

/** Same-turn double presses prove the ref lock, before React can commit `disabled`. */
const press = async (target: HTMLButtonElement): Promise<void> => {
  clock ??= installManualClock();
  await interact(() => {
    target.click();
    target.click();
  });
  // The shared busy Button keeps focus (aria-disabled); a control of its own may still be natively disabled.
  expect(target.disabled || target.getAttribute('aria-disabled') === 'true').toBe(true);
  expect(target.getAttribute('aria-busy')).toBe('true');
  const timers = clock;
  await interact(() => timers.advance(175));
  expect(target.querySelector('[data-spinner]') !== null).toBe(true);
};

const scanRoutes = {
  'GET /v1/claude-code/update': UPDATE_OK('2.1.0'),
  'GET /v1/codex/update': UPDATE_OK('0.9.0'),
  'GET /v1/runtimes/machine': machine(),
};
const absent = scanOf({ claude: 'absent', codex: 'absent' });
const REFUSED = 'This machine refused the request';

describe('runtime actions wait on the pressed control (B5-24)', () => {
  for (const fails of [false, true]) {
    const outcome = fails ? 'failure' : 'success';

    for (const Control of [RuntimeModelControls, RuntimeEffortControls]) {
      it(`${Control.name}: native picker sends once, spins, and settles on ${outcome}`, async () => {
        const held = Promise.withResolvers<void>();
        let sent = 0;
        const view = await open(
          <Control
            open
            canControl
            onClose={() => undefined}
            view={{ config: { id: 's-1', harness: 'codex' }, state: { status: 'running', promptReady: true } }}
            catalogs={{
              load: async () => {
                throw new Error('No catalog');
              },
            }}
            api={{
              runtime: async () => {
                sent += 1;
                await held.promise;
              },
            }}
          />,
        );
        await settle();
        const target = must(
          [...view.container.querySelectorAll('button')].find(item => item.textContent?.includes('Use native picker')),
          'native picker',
        );
        await press(target);
        expect(sent).toBe(1);
        await interact(() => (fails ? held.reject(new Error(REFUSED)) : held.resolve()));
        expect(target.disabled).toBe(false);
        expect(target.querySelector('[data-spinner]') === null).toBe(true);
        // The answer is a line of the page, so it outlives the menu; the menu itself says nothing.
        const says = fails ? REFUSED : 'Codex opened its native picker';
        expect(pageSays(fails ? 'refused' : 'answer').join()).toContain(says);
        expect(view.container.textContent).not.toContain(says);
      });
    }

    it(`install-harness: one press sends the install once and settles on ${outcome}`, async () => {
      clock ??= installManualClock();
      const install = Promise.withResolvers<unknown>();
      const calls: Call[] = [];
      const client = scripted(
        {
          'GET /v1/runtimes/setup/scan': absent,
          'GET /v1/runtimes/machine/tools/install/progress': { running: false, items: [] },
          'POST /v1/runtimes/machine/tools/install': () => install.promise,
        },
        calls,
      );
      const view = await open(
        <InstallHarness client={client} harness="codex" label="Codex" onInstalled={() => undefined} />,
      );
      await settle();
      const run = button(view.container, '[data-install-run]');
      await interact(() => {
        run.click();
        run.click();
      });
      expect(calls.filter(call => call.route.includes('/install') && call.route.startsWith('POST'))).toHaveLength(1);
      await interact(() =>
        fails
          ? install.reject(new Error(REFUSED))
          : install.resolve({
              outcomes: [{ harness: 'codex', outcome: 'installed', command: 'npm i -g @openai/codex', output: [] }],
            }),
      );
      await settle();
      if (fails) expect(view.container.textContent).toContain(REFUSED);
    });

    it(`missing-tool: the sign-in is told only when the tool is here, on ${outcome}`, async () => {
      clock ??= installManualClock();
      let told = 0;
      const install = Promise.withResolvers<unknown>();
      let scans = 0;
      const client = scripted(
        {
          // Not here before the install, here after a good one.
          'GET /v1/runtimes/setup/scan': () => (scans++ === 0 || fails ? absent : scanOf({ claude: 'absent' })),
          'GET /v1/runtimes/machine/tools/install/progress': { running: false, items: [] },
          'POST /v1/runtimes/machine/tools/install': () => install.promise,
        },
        [],
      );
      const answer = {
        outcomes: [
          fails
            ? {
                harness: 'codex',
                outcome: 'failed',
                cause: 'failed',
                reason: REFUSED,
                manualCommand: 'npm i',
                output: [],
              }
            : { harness: 'codex', outcome: 'installed', command: 'npm i -g @openai/codex', output: [] },
        ],
      };
      const Panel = createMissingToolPanel(client as unknown as LiveRuntimesClient) as ComponentType<object>;
      const slot = { harness: 'codex', label: 'Codex', onInstalled: () => (told += 1) };
      const view = await open(<Panel {...slot} />);
      await settle();
      await interact(() => button(view.container, '[data-install-run]').click());
      expect(told).toBe(0);
      await interact(() => install.resolve(answer));
      await settle();
      expect(told).toBe(fails ? 0 : 1);
      if (fails) expect(view.container.textContent).toContain(REFUSED);
      expect((await open(<Panel />)).container.textContent).toBe('');
    });

    it(`missing-tool slot: "bare" reaches the card (${outcome})`, async () => {
      const client = scripted(
        {
          ...scanRoutes,
          'GET /v1/runtimes/setup/scan': absent,
          'GET /v1/runtimes/machine/tools/install/progress': { running: false, items: [] },
        },
        [],
      );
      const Panel = createMissingToolPanel(client as unknown as LiveRuntimesClient) as ComponentType<object>;
      const props = { harness: 'codex', label: 'Codex', onInstalled: () => undefined };
      const bare = await open(<Panel {...({ ...props, bare: true } as object)} />);
      await settle();
      expect(bare.container.querySelector('[data-install-panel]')?.className ?? '').not.toContain('kt-panel');
      const framed = await open(<Panel {...props} />);
      await settle();
      expect(framed.container.querySelector('[data-install-panel]')?.className ?? '').toContain('kt-panel');
    });

    it(`import-step: a confirmed read stays visible and settles on ${outcome}`, async () => {
      const held = Promise.withResolvers<unknown>();
      const calls: Call[] = [];
      const client = scripted(
        {
          ...scanRoutes,
          'GET /v1/runtimes/setup/scan': (call: Call) =>
            call.quiet ? { code: 'grant_step_up_required' } : held.promise,
        },
        calls,
      );
      const view = await open(<ImportStep client={client} machineName="studio" />);
      await settle();
      await press(button(view.container, '[data-import-look]'));
      expect(calls.filter(call => call.route.endsWith('/scan') && !call.quiet)).toHaveLength(1);
      await interact(() => (fails ? held.reject(new Error(REFUSED)) : held.resolve(absent)));
      await settle();
      expect(view.container.querySelector('[data-spinner]') === null).toBe(true);
      expect(view.container.textContent).toContain(fails ? REFUSED : 'Install Claude Code');
    });

    it(`tool-page: install stays busy and settles on ${outcome}`, async () => {
      const held = Promise.withResolvers<unknown>();
      const calls: Call[] = [];
      const client = scripted(
        {
          ...scanRoutes,
          'GET /v1/runtimes/setup/scan': absent,
          'POST /v1/runtimes/machine/tools/install': () => held.promise,
        },
        calls,
      );
      const view = await open(<ImportStep client={client} machineName="studio" />);
      await settle();
      const run = button(view.container, '[data-install-run]');
      await press(run);
      expect(calls.filter(call => call.route.endsWith('/install'))).toHaveLength(1);
      await interact(() =>
        fails
          ? held.reject(new Error(REFUSED))
          : held.resolve({
              outcomes: [
                {
                  harness: 'claude-code',
                  outcome: 'installed',
                  command: 'brew install --cask claude-code',
                  output: [],
                },
              ],
            }),
      );
      await settle();
      expect(run.disabled).toBe(false);
      expect(run.querySelector('[data-spinner]') === null).toBe(true);
      expect(view.container.textContent).toContain(fails ? REFUSED : 'installed');
    });

    it(`your-setup-page: retry stays visible and settles on ${outcome}`, async () => {
      const held = Promise.withResolvers<unknown>();
      const calls: Call[] = [];
      const client = scripted(
        {
          ...scanRoutes,
          'GET /v1/runtimes/setup/scan': (call: Call) =>
            call.quiet ? { code: 'grant_step_up_required' } : held.promise,
        },
        calls,
      );
      const view = await open(
        <YourSetup client={client} machineName="studio" hasSetup={false} step={undefined} reaches={[]} />,
      );
      await settle();
      await press(button(view.container, '[data-your-setup] button'));
      expect(calls.filter(call => call.route.endsWith('/scan') && !call.quiet)).toHaveLength(1);
      await interact(() => (fails ? held.reject(new Error(REFUSED)) : held.resolve(absent)));
      await settle();
      expect(view.container.querySelector('[data-spinner]') === null).toBe(true);
      if (fails) expect(view.container.textContent).toContain(REFUSED);
      else expect(view.container.querySelector('[data-your-setup-read]') === null).toBe(true);
    });

    it(`tool-page: check again sends once and settles on ${outcome}`, async () => {
      const held = Promise.withResolvers<unknown>();
      const calls: Call[] = [];
      let reads = 0;
      const client = scripted(
        {
          ...scanRoutes,
          'GET /v1/runtimes/setup/scan': () => (reads++ === 0 ? absent : held.promise),
        },
        calls,
      );
      const view = await open(<ImportStep client={client} machineName="studio" />);
      await settle();
      await press(button(view.container, '[data-install-recheck]'));
      expect(calls.filter(call => call.route.endsWith('/scan'))).toHaveLength(2);
      await interact(() => (fails ? held.reject(new Error(REFUSED)) : held.resolve(absent)));
      await settle();
      expect(view.container.querySelector('[data-spinner]') === null).toBe(true);
      if (fails) expect(view.container.textContent).toContain(REFUSED);
      else expect(button(view.container, '[data-install-recheck]').disabled).toBe(false);
    });

    it(`disable-switch: enabling sends once and settles on ${outcome}`, async () => {
      const held = Promise.withResolvers<unknown>();
      const calls: Call[] = [];
      const client = scripted(
        {
          ...scanRoutes,
          'POST /v1/runtimes/proposals': stagedFrom,
          'POST /v1/runtimes/proposals/:proposalId/apply': () => held.promise,
        },
        calls,
      );
      let changed = 0;
      function Switch() {
        const changes = useAccountChanges({ client });
        return (
          <DisableSwitch
            target={{ kind: 'login', id: 'codex' }}
            disabled={{ source: 'login', reason: 'Paused' }}
            machineName="studio"
            online
            changes={changes}
            onChanged={() => {
              changed += 1;
            }}
          />
        );
      }
      const view = await open(<Switch />);
      await settle();
      const toggle = button(view.container, '[data-disable-toggle]');
      await press(toggle);
      expect(calls.filter(call => call.route.endsWith('/proposals'))).toHaveLength(1);
      await interact(() =>
        fails
          ? held.reject(new Error(REFUSED))
          : held.resolve({ outcome: 'executed', executor: 'setup', summary: 'Enabled.' }),
      );
      await settle();
      expect(toggle.disabled).toBe(false);
      expect(toggle.querySelector('[data-spinner]') === null).toBe(true);
      expect(view.container.querySelector('[data-disable-error]') !== null).toBe(fails);
      expect(changed).toBe(fails ? 0 : 1);
    });

    it(`copy-settings: reading sends once and settles on ${outcome}`, async () => {
      const held = Promise.withResolvers<unknown>();
      const retry = Promise.withResolvers<unknown>();
      let reads = 0;
      const calls: Call[] = [];
      const source = scripted(
        {
          'GET /v1/runtimes/export': () => (reads++ === 0 ? held.promise : retry.promise),
          'GET /v1/runtimes/machine': machine(),
        },
        calls,
      );
      const client = scripted({
        ...scanRoutes,
        'POST /v1/runtimes/proposals': Object.assign(new Error(CLONE_REVIEW_STALE), {
          status: 409,
          code: 'clone_review_stale',
        }),
        'POST /v1/runtimes/clone/review': {
          mode: 'first',
          source: { name: 'source', verified: 'browser' },
          items: [],
          settings: [],
          logins: [],
          keys: [],
          same: { count: 0, probable: 0 },
          fingerprint: 'fp',
        },
      });
      const reach = {
        daemon: 'source',
        machine: 'source',
        online: true,
        locked: false,
        client: source,
      } as unknown as DaemonReach;
      function Copy() {
        const changes = useAccountChanges({ client });
        return (
          <CopySettings client={client} machineName="studio" hasSetup={false} changes={changes} reaches={[reach]} />
        );
      }
      const view = await open(<Copy />);
      await interact(() =>
        must(view.container.querySelector<HTMLInputElement>('input[type="radio"]'), 'source').click(),
      );
      await press(button(view.container, '[data-copy-read]'));
      expect(calls.filter(call => call.route.endsWith('/export'))).toHaveLength(1);
      await interact(() =>
        fails
          ? held.reject(new Error(REFUSED))
          : held.resolve({
              format: 'ferretry-clone',
              version: 1,
              machine: 'source',
              daemon: 'fy_daemon_source',
              exportedAt: '2026-11-14T09:00:00.000Z',
              credentials: [],
              components: {},
              profiles: {},
              runtimes: {},
              files: [],
              notCopied: [],
              keys: {},
            }),
      );
      await settle();
      expect(view.container.querySelector('[data-spinner]') === null).toBe(true);
      if (fails) {
        expect(button(view.container, '[data-copy-read]').disabled).toBe(false);
        expect(view.container.textContent).toContain(REFUSED);
      } else {
        expect(view.container.querySelector('[data-copy-review]') !== null).toBe(true);
        await interact(() => button(view.container, '[data-copy-stage]').click());
        await settle();
        // Clearing the stale refusal must not unmount the pressed Review again button.
        await press(button(view.container, '[data-copy-review-again]'));
        expect(calls.filter(call => call.route.endsWith('/export'))).toHaveLength(2);
        await interact(() => retry.reject(new Error(REFUSED)));
        await settle();
        expect(button(view.container, '[data-copy-read]').disabled).toBe(false);
        expect(view.container.textContent).toContain(REFUSED);
        expect(view.container.querySelector('[data-spinner]') === null).toBe(true);
      }
    });
  }
});
