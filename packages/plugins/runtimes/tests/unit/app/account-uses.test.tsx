/**
 * "Used by" on an account's page: the coding agents that run on it, each the shared row; a name a person gave a runtime is said first on
 * line two, and a list that could not be read is not the same as nobody using the account.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { AccountUses } from '../../../app/views/account-uses.tsx';
import { mount, must } from '../support/dom.ts';
import { machine, runtime } from './features/fleet/account-support.ts';

afterEach(() => {
  window.history.pushState({}, '', '/');
});

const draw = async (runtimes: Parameters<typeof AccountUses>[0]['runtimes']) => {
  window.history.pushState({}, '', '/d/d1/settings/logins/logins');
  return await mount(
    <AccountUses
      machine={machine()}
      runtimes={runtimes}
      loginId="claude-personal"
      name="Claude · personal"
      harnesses={['claude-code']}
    />,
  );
};

const usedBy = (container: ParentNode): string =>
  must(container.querySelector('[data-login-used-by]'), 'the Used by section').textContent ?? '';

describe('Used by, on an account’s page', () => {
  it('says "Could not read which coding agents use this account" when the list could not be read, never "No coding agent uses this account yet"', async () => {
    const view = await draw(null);
    expect(usedBy(view.container)).toContain('Could not read which coding agents use this account');
    expect(view.container.querySelector('[data-login-used-by-unread]')).not.toBeNull();
    expect(usedBy(view.container)).not.toContain('No coding agent uses this account yet');
    await view.unmount();
  });

  it('says "No coding agent uses this account yet" only when the list was read and is empty', async () => {
    const view = await draw([]);
    expect(usedBy(view.container)).toContain('No coding agent uses this account yet.');
    expect(view.container.querySelector('[data-login-used-by-unread]')).toBeNull();
    await view.unmount();
  });

  it('says a name a person gave first on line two, and none when there is no name or it is the CLI name', async () => {
    const view = await draw([
      runtime({ name: 'claude-a', label: 'Studio' }),
      runtime({ name: 'claude-b', label: 'claude-b' }),
      runtime({ name: 'claude-c' }),
    ]);
    const called = (name: string) =>
      view.container.querySelector(`[data-agent-row="${name}"] .fy-agent-row__called`)?.textContent ?? null;
    expect(called('claude-a')).toBe('Studio');
    expect(called('claude-b')).toBeNull();
    expect(called('claude-c')).toBeNull();
    const second = must(view.container.querySelector('[data-agent-row="claude-a"] .fy-agent-row__second'), 'line two');
    expect(second.firstElementChild?.className).toContain('fy-agent-row__called');
    await view.unmount();
  });

  it('leaves out a name that only repeats the account, whatever its case', async () => {
    const view = await draw([
      runtime({ name: 'claude-a', label: 'claude · PERSONAL' }),
      runtime({ name: 'claude-b', label: ' Claude · personal ' }),
      runtime({ name: 'claude-c', label: 'Studio' }),
    ]);
    const called = (name: string) =>
      view.container.querySelector(`[data-agent-row="${name}"] .fy-agent-row__called`)?.textContent ?? null;
    expect(called('claude-a')).toBeNull();
    expect(called('claude-b')).toBeNull();
    expect(called('claude-c')).toBe('Studio');
    await view.unmount();
  });
});

describe('Use it with, on an account’s page: the reason an agent is not offered', () => {
  const useIt = async (harnesses: readonly string[], tools: { harness: string; label: string }[]): Promise<string> => {
    window.history.pushState({}, '', '/d/d1/settings/logins/logins');
    const view = await mount(
      <AccountUses
        machine={machine({ tools: tools.map(tool => ({ ...tool, installed: true, command: `/bin/${tool.harness}` })) })}
        runtimes={[]}
        loginId="glm-key"
        name="GLM key"
        harnesses={harnesses}
      />,
    );
    const words = view.container.querySelector('[data-login-not-with]')?.textContent ?? '';
    await view.unmount();
    return words;
  };

  it('says one quiet line with the reason for each agent that cannot start on it', async () => {
    const words = await useIt(
      ['claude-code', 'kiro'],
      [
        { harness: 'claude-code', label: 'Claude Code' },
        { harness: 'codex', label: 'Codex' },
        { harness: 'kiro', label: 'Kiro' },
      ],
    );
    // Codex: the daemon does not take this kind of login for it. Kiro: it takes it, but there is no model to start on yet.
    expect(words).toBe('Not with Codex (cannot use this kind of login), Kiro (no model for it yet).');
  });

  it('says nothing when every agent can start on it', async () => {
    expect(
      await useIt(
        ['claude-code', 'codex'],
        [
          { harness: 'claude-code', label: 'Claude Code' },
          { harness: 'codex', label: 'Codex' },
        ],
      ),
    ).toBe('');
  });
});
