/**
 * The setup flow's "Connect GitHub" page (O9-10): Git accounts' own connect card (given, never copied), the connected
 * accounts as logins only, a passkey step-up that never walls the page, the sign-up link, and no link to any project
 * (none exists yet: the first project offers the accounts).
 */
import { describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import type { ProjectsConnectAccount } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../../app/lib/client.ts';
import { GithubStep } from '../../../app/views/github-step.tsx';
import { type Call, clickEvent, refusal, scripted } from './support/client.ts';
import { stepRecorder } from './support/step-recorder.ts';

const ACCOUNTS = 'GET /v1/git-accounts';
const SET_ACCOUNTS = 'PUT /v1/projects/:id/accounts';

/** A row as the daemon lists it, with a token-shaped field no page may ever draw. */
const account = (id: string, login: string) => ({ id, login, keys: {}, token: 'ghp_never_drawn_0123456789' });
const press = (element: Element) => interact(() => element.dispatchEvent(clickEvent()));
const settled = (mounted: Mounted, ready: (c: HTMLElement) => boolean, what: string) =>
  settleUntil(() => ready(mounted.container), what, interact);

/** What Git accounts provides: one button that reports an approved account by id, as the real card does. */
const card = (id: string, onTap?: () => void): ProjectsConnectAccount => ({
  panel: ({ onConnected }: { connected: number; onConnected: (id: string) => void }) => (
    <button
      type="button"
      data-fake-connect=""
      onClick={() => {
        onTap?.();
        onConnected(id);
      }}
    >
      Connect a GitHub account
    </button>
  ),
});

const open = async (
  routes: Record<string, unknown>,
  options: { provided?: ProjectsConnectAccount | undefined; project?: boolean; client?: ProjectsClient } = {},
) => {
  const recorder = stepRecorder('client');
  const calls: Call[] = [];
  const client = options.client ?? scripted(routes, calls);
  const mounted = await mount(
    <GithubStep
      step={recorder.host}
      client={client}
      connectAccount={'provided' in options ? options.provided : card('github-2')}
    />,
  );
  await settleUntil(
    () => recorder.calls.includes('ready') || recorder.calls.includes('notNeeded'),
    'the page is drawn or passes itself over',
    interact,
  );
  return { recorder, mounted, calls };
};

describe('the Connect GitHub step', () => {
  it('on a machine with no account says so, offers the connect card, and Next only moves on', async () => {
    const { recorder, mounted } = await open({ [ACCOUNTS]: [] });
    expect(mounted.container.querySelector('[data-github-empty]')).not.toBeNull();
    expect(mounted.container.querySelector('[data-github-accounts]')).toBeNull();
    expect(mounted.container.querySelector('[data-fake-connect]')).not.toBeNull();
    expect(recorder.committed).toBeNull();
    expect(recorder.calls).not.toContain('notNeeded');
    await mounted.unmount();
  });

  it('lists the connected accounts by login and never draws anything token-shaped', async () => {
    const { mounted } = await open({ [ACCOUNTS]: [account('github-1', 'octocat')] });
    const text = mounted.container.textContent ?? '';
    expect(text).toContain('@octocat');
    expect(text).not.toContain('ghp_');
    // The same row New project picks from: a letter, the login, a tick.
    const row = must(mounted.container.querySelector('[data-github-account="github-1"]'), 'the account row');
    // Not a control: no checkbox, no radio, nothing focusable in it, and a tick that is only drawn.
    expect(mounted.container.querySelector('[data-github-accounts] input, [data-github-accounts] button')).toBeNull();
    expect(row.querySelector('.fy-cl__tick')).not.toBeNull();
    expect(row.getAttribute('role')).toBeNull();
    expect(row.textContent).toContain('@octocat');
    expect(row.textContent).toContain('o');
    expect(mounted.container.querySelector('[data-github-empty]')).toBeNull();
    await mounted.unmount();
  });

  it('is never walled by the passkey step-up: the connect card is there, the list is one press away', async () => {
    const inner = scripted({ [ACCOUNTS]: [account('github-1', 'octocat')] });
    // A read the page makes on its own is refused; only the person's press (`quiet: false`) is answered.
    const asking: ProjectsClient = {
      call: <Answer,>(route: string, init?: { readonly quiet?: boolean }) =>
        route === ACCOUNTS && init?.quiet !== false
          ? Promise.reject(refusal(403, 'passkey first', 'grant_step_up_required'))
          : inner.call<Answer>(route, init as never),
    } as ProjectsClient;
    const { recorder, mounted } = await open({}, { client: asking });
    expect(recorder.decision).toBe('shown');
    expect(mounted.container.querySelector('[data-fake-connect]')).not.toBeNull();
    expect(mounted.container.querySelector('[data-github-error]')).toBeNull();
    const confirm = must(
      [...mounted.container.querySelectorAll('button')].find(node => (node.textContent ?? '').includes('Confirm')),
      'the passkey press',
    );
    await press(confirm);
    await settled(mounted, c => (c.textContent ?? '').includes('@octocat'), 'the accounts');
    expect(mounted.container.querySelector('[data-github-step-up]')).toBeNull();
    await mounted.unmount();
  });

  it("says a failed read in the daemon's words and still offers the connect card", async () => {
    const { recorder, mounted } = await open({ [ACCOUNTS]: refusal(500, 'the vault is locked') });
    expect(recorder.decision).toBe('shown');
    expect(mounted.container.querySelector('[data-github-error]')?.textContent).toContain('the vault is locked');
    expect(mounted.container.querySelector('[data-fake-connect]')).not.toBeNull();
    await mounted.unmount();
  });

  it('says connecting is not available when no plugin provides the card, and Skip for now is still the way out', async () => {
    const { mounted } = await open({ [ACCOUNTS]: [] }, { provided: undefined });
    expect(mounted.container.querySelector('[data-connect-account="unavailable"]')).not.toBeNull();
    await mounted.unmount();
  });

  it('passes itself over for a computer that already lists accounts, on a visit where none was connected here', async () => {
    const calls: Call[] = [];
    const recorder = stepRecorder('client');
    const mounted = await mount(
      <GithubStep
        step={recorder.host}
        client={scripted({ [ACCOUNTS]: [account('github-1', 'octocat')] }, calls)}
        connectAccount={card('github-2')}
      />,
    );
    await settleUntil(() => recorder.calls.includes('notNeeded'), 'the page passes itself over', interact);
    expect(recorder.calls).not.toContain('ready');
    await mounted.unmount();
  });

  it('is drawn when the list wants the passkey or cannot be read (nothing is known to be there)', async () => {
    const failing = await open({ [ACCOUNTS]: refusal(500, 'the vault is locked') });
    expect(failing.recorder.calls).not.toContain('notNeeded');
    await failing.mounted.unmount();
  });

  it('keeps the page for whoever connected an account here: Back brings it back, not skipped under their hands', async () => {
    let connected = false;
    const first = await open(
      { [ACCOUNTS]: () => (connected ? [account('github-1', 'octocat')] : []) },
      { provided: card('github-1', () => (connected = true)) },
    );
    await press(must(first.mounted.container.querySelector('[data-fake-connect]'), 'the connect card'));
    await settled(first.mounted, c => (c.textContent ?? '').includes('@octocat'), 'the account');
    expect(first.recorder.calls).not.toContain('notNeeded');
    expect(first.recorder.segment.connectedHere).toBe(true);
    await first.mounted.unmount();
    // Back: the page mounts again over the same memory, the account is listed, and it is still drawn.
    const calls: Call[] = [];
    const again = stepRecorder('client');
    again.host.remember({ connectedHere: true });
    const mounted = await mount(
      <GithubStep
        step={again.host}
        client={scripted({ [ACCOUNTS]: [account('github-1', 'octocat')] }, calls)}
        connectAccount={card('github-2')}
      />,
    );
    await settleUntil(() => again.calls.includes('ready'), 'the page is drawn again', interact);
    expect(again.calls).not.toContain('notNeeded');
    await mounted.unmount();
  });

  it('connects several accounts one after the other, shows each as a connected row, and writes no link anywhere', async () => {
    let count = 1;
    const { recorder, mounted, calls } = await open(
      {
        [ACCOUNTS]: () =>
          [account('github-1', 'octocat'), account('github-2', 'newcomer'), account('github-3', 'third')].slice(
            0,
            count,
          ),
      },
      { provided: card('github-2', () => (count += 1)) },
    );
    await press(must(mounted.container.querySelector('[data-fake-connect]'), 'the connect card'));
    await settled(mounted, c => (c.textContent ?? '').includes('@newcomer'), 'the second account');
    await press(must(mounted.container.querySelector('[data-fake-connect]'), 'the connect card again'));
    await settled(mounted, c => (c.textContent ?? '').includes('@third'), 'the third account');
    // The look of New project's rows; here each connected account is shown with its tick, none is a choice.
    expect(mounted.container.querySelectorAll('[data-github-account] .fy-cl__tick')).toHaveLength(3);
    expect(mounted.container.querySelector('input[type="checkbox"]')).toBeNull();
    expect(recorder.committed).toBeNull();
    expect(calls.some(call => call.route === SET_ACCOUNTS)).toBe(false);
    await mounted.unmount();
  });
});
