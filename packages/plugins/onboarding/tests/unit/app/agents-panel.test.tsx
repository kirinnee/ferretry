/**
 * THE PANEL READS THE SHARED SCAN FOR WHAT IT CAN INSTALL: the panel looks at the machine's one scan read (one read per machine, never
 * one per page), turns it into each row's words and plan, installs through the one install route on Next (naming the command shown), and
 * reads the machine again afterwards so the pages that follow see the tool.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { REAL_PROVIDER_PRESET_CATALOG } from '@ferretry/plugin-logins/contract/testing';
import { createAgentsPanel } from '../../../app/features/agents/agents-panel.tsx';
import { forgetSetupScanAhead, readSetupScanAhead, useScan } from '../../../app/features/setup-flow/machine-scan.ts';
import { hostScan } from '../../fixtures/host-scan.ts';

ensureDom();

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
  held.save = null;
  held.nexts = 0;
});

const SCAN = 'GET /v1/runtimes/setup/scan';
const INSTALL = 'POST /v1/runtimes/machine/tools/install';

/** The machines whose flow this test opened: closed again after each test, as the flow closes its read when it ends. */
const opened: PluginClient[] = [];
afterEach(() => {
  for (const client of opened.splice(0)) forgetSetupScanAhead(client);
});

/** A machine whose scan answers `installed` (or is refused: `null`); the flow's read-ahead is started as the flow starts it. */
const machine = (
  installed: boolean | null,
  outcome: 'installed' | 'failed' = 'installed',
  failing: 'claude-code' | 'opencode' = 'claude-code',
) => {
  const calls: { route: string; options: unknown }[] = [];
  const client = {
    call: async (route: string, options?: unknown) => {
      calls.push({ route, options });
      if (route === 'GET /v1/logins/presets') return REAL_PROVIDER_PRESET_CATALOG;
      if (route === 'GET /v1/onboarding')
        return {
          steps: [],
          complete: false,
          setUp: false,
          harnesses: [
            {
              key: 'claude-code',
              label: 'Claude Code',
              install: installed === true ? { found: true, version: '2.1.0' } : { found: false, reason: 'not here' },
            },
            { key: 'codex', label: 'Codex', install: { found: false, reason: 'not here' } },
            { key: 'opencode', label: 'OpenCode', accepts: ['api-key'], install: { found: false, reason: 'not here' } },
          ],
        };
      if (route === SCAN) {
        if (installed === null) throw new Error('the scan was refused');
        const scan = hostScan(installed);
        // A harness beyond Claude Code and Codex, whose plan is Ferretry's own pinned download.
        return {
          ...scan,
          tools: [
            ...scan.tools,
            {
              harness: 'opencode',
              label: 'OpenCode',
              installed: false,
              install: { kind: 'runnable', command: 'download OpenCode 2.0.4 (npm and Node never run)', pinned: true },
            },
          ],
        };
      }
      if (route === INSTALL)
        return {
          outcomes: [
            outcome === 'installed'
              ? { harness: 'claude-code', outcome: 'installed', command: 'install claude', output: [] }
              : failing === 'opencode'
                ? {
                    harness: 'opencode',
                    outcome: 'failed',
                    cause: 'needs-admin',
                    reason: 'The download could not be saved.',
                    manualCommand: 'download OpenCode 2.0.4 (npm and Node never run)',
                    output: [],
                  }
                : {
                    harness: 'claude-code',
                    outcome: 'failed',
                    cause: 'needs-admin',
                    reason: 'It needs admin rights.',
                    manualCommand: 'sudo install claude',
                    output: [],
                  },
          ],
        };
      if (route === 'GET /v1/claude-code/update') return { installed: { state: 'ok', version: '2.1.0' } };
      if (route === 'GET /v1/codex/update') return { installed: null };
      throw new Error(`unexpected route ${route}`);
    },
  } as unknown as PluginClient;
  opened.push(client);
  readSetupScanAhead(client);
  return {
    client,
    scans: () => calls.filter(call => call.route === SCAN).length,
    installs: () => calls.filter(call => call.route === INSTALL),
  };
};

const held: { save: (() => Promise<void>) | null; nexts: number } = { save: null, nexts: 0 };
const step = {
  ready: () => undefined,
  segment: {},
  remember: () => undefined,
  next: () => {
    held.nexts += 1;
  },
  commit: (save: (() => Promise<void>) | null) => {
    held.save = save;
  },
} as never;

const settle = () => interact(() => new Promise<void>(resolve => setTimeout(resolve, 20)));
const rowText = (name: string): string => view?.container.querySelector(`[data-choice="${name}"]`)?.textContent ?? '';
const box = (name: string): HTMLInputElement =>
  must(view?.container.querySelector<HTMLInputElement>(`[data-choice="${name}"] input`), name);

describe('the AI tools panel over the shared scan', () => {
  it('says how each tool gets here from the plan in the scan, and signed-in words', async () => {
    const { client } = machine(false);
    const Panel = createAgentsPanel(client);
    view = await mount(<Panel step={step} />);
    await settle();
    expect(rowText('claude-code')).toContain('Installs with ');
    // A harness beyond the first two takes its plan from the same scan; a pinned one says it downloads the official release, and its plan's own text is never shown.
    expect(rowText('opencode')).toContain('Downloads the official release, checked first · Uses an API key you add');
    expect(rowText('opencode').toLowerCase()).not.toContain('npm');
    // Codex has no plan in the scan: the registry's own sentence, and it cannot be ticked.
    expect(rowText('codex')).toContain('not here');
    expect(box('codex').disabled).toBe(true);
  });

  it('Next installs a ticked tool through the install route with the command the plan showed, then reads the machine again', async () => {
    const { client, scans, installs } = machine(false);
    const Panel = createAgentsPanel(client);
    view = await mount(<Panel step={step} />);
    await settle();
    await interact(() => box('claude-code').click());
    // CHANGED ROW: Next starts the install and the page stays (a SaidOnPage) on its installing page.
    await interact(async () => {
      await held.save?.().catch(() => undefined);
    });
    await settle();
    expect(installs()).toHaveLength(1);
    expect(installs()[0]?.options).toEqual({
      body: {
        harnesses: ['claude-code'],
        shown: [{ harness: 'claude-code', command: 'npm install --global @fake/claude-code' }],
      },
    });
    // The first read, and one more for the pages after the install.
    await settle();
    expect(scans()).toBe(2);
    expect(held.nexts).toBe(1);
  });

  it("a failed install keeps the page and says the daemon's sentence, with the command to run by hand", async () => {
    const { client } = machine(false, 'failed');
    const Panel = createAgentsPanel(client);
    view = await mount(<Panel step={step} />);
    await settle();
    await interact(() => box('claude-code').click());
    // CHANGED ROW: the failure is said on the failed row (its whole sentence behind "Why"), not thrown from Next.
    await interact(async () => {
      await held.save?.().catch(() => undefined);
    });
    await settle();
    const failure = view?.container.querySelector('[data-install-item="claude-code"]')?.textContent ?? '';
    expect(failure).toContain('Claude Code could not be installed: It needs admin rights.');
    expect(failure).toContain('sudo install claude');
  });

  it('a failed PINNED install says the sentence and offers no "run:" clause (its plan text is a description, not a command)', async () => {
    const { client } = machine(false, 'failed', 'opencode');
    const Panel = createAgentsPanel(client);
    view = await mount(<Panel step={step} />);
    await settle();
    await interact(() => box('opencode').click());
    // CHANGED ROW: said on the failed row, not thrown from Next.
    await interact(async () => {
      await held.save?.().catch(() => undefined);
    });
    await settle();
    const failure = view?.container.querySelector('[data-install-item="opencode"]')?.textContent ?? '';
    expect(failure).toContain('OpenCode could not be installed: The download could not be saved.');
    expect(failure).not.toContain('run:');
    expect(failure).not.toMatch(/npm/i);
    expect(rowText('opencode')).not.toMatch(/npm/i);
  });

  it('installs nothing for a tool that is already installed here', async () => {
    const { client, installs } = machine(true);
    const Panel = createAgentsPanel(client);
    view = await mount(<Panel step={step} />);
    await settle();
    expect(box('claude-code').checked).toBe(true);
    expect(rowText('claude-code')).toContain('Installed 2.1.0');
    expect(held.save).toBeNull();
    expect(installs()).toHaveLength(0);
  });

  it('asks the machine once: a back-step to the page draws the same read again, never another scan', async () => {
    const { client, scans } = machine(true);
    const Panel = createAgentsPanel(client);
    view = await mount(<Panel step={step} />);
    await settle();
    await view.unmount();
    view = await mount(<Panel step={step} />);
    await settle();
    expect(rowText('claude-code')).toContain('signed in');
    expect(scans()).toBe(1);
  });

  it("shows the registry's own words, and asks nothing, when the flow holds no read (the page never scans for itself)", async () => {
    const { client, scans } = machine(true);
    forgetSetupScanAhead(client);
    await settle();
    const Panel = createAgentsPanel(client);
    view = await mount(<Panel step={step} />);
    await settle();
    expect(rowText('claude-code')).toContain('Installed 2.1.0');
    expect(rowText('claude-code')).not.toContain('signed in');
    // Only the flow's own read, started before the flow "closed": the page asked for no other.
    expect(scans()).toBe(1);
  });

  it("a read that was refused shows the registry's words, and the page, another reader and the page again make no extra call", async () => {
    const { client, scans } = machine(null);
    await settle();
    const Panel = createAgentsPanel(client);
    view = await mount(<Panel step={step} />);
    await settle();
    expect(rowText('claude-code')).toContain('not here');
    expect(scans()).toBe(1);
    await view.unmount();
    // Another reader of the machine's scan (the Settings import) asks the machine for itself.
    function Reader(): null {
      useScan(client, { run: 'settings-import', refresh: true });
      return null;
    }
    view = await mount(<Reader />);
    await settle();
    expect(scans()).toBe(2);
    expect(held.nexts).toBe(1);
    await view.unmount();
    view = await mount(<Panel step={step} />);
    await settle();
    expect(scans()).toBe(2);
    expect(held.nexts).toBe(1);
  });
});
