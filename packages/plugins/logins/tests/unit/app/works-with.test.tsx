import { describe, expect, it } from 'bun:test';
import { WorksWith, worksWithWords } from '../../../app/features/works-with.tsx';
import { login } from '../cli/fakes.ts';
import { interact, mount } from '../support/dom.ts';
import { scripted } from './support/client.ts';

const MACHINE = 'GET /v1/runtimes/machine';

const tool = (harness: string, label: string, installed: boolean) => ({ harness, label, installed });

const settle = (): Promise<void> => interact(() => new Promise(resolve => setTimeout(resolve, 10)));

describe('worksWithWords', () => {
  const dual = login({ harnesses: ['claude-code', 'codex'] });

  it('names a login’s one tool alone, and two with "and"', () => {
    expect(worksWithWords(login({ harnesses: ['codex'] }), [])).toBe('Codex');
    expect(worksWithWords(dual, [])).toBe('Claude Code and Codex');
  });

  it('puts the tools installed on this machine first, and says them as the machine labels them', () => {
    const tools = [tool('claude-code', 'Claude Code CLI', false), tool('codex', 'Codex CLI', true)];
    expect(worksWithWords(dual, tools)).toBe('Codex CLI and Claude Code CLI');
  });

  it('names three, then counts the rest, but never hides a single one behind "1 more"', () => {
    const keys = ['a', 'b', 'c', 'd', 'e'];
    const tools = keys.map(key => tool(key, key.toUpperCase(), true));
    const many = (count: number) => worksWithWords(login({ harnesses: keys.slice(0, count) }), tools);
    expect(many(3)).toBe('A, B and C');
    expect(many(4)).toBe('A, B, C and D');
    expect(many(5)).toBe('A, B, C and 2 more');
  });
});

describe('WorksWith', () => {
  it('draws nothing until the machine has answered, then the line with the installed tool first', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const view = await mount(
      <WorksWith
        login={login({ harnesses: ['claude-code', 'codex'] })}
        client={scripted({
          [MACHINE]: async () => {
            await gate;
            return { tools: [tool('claude-code', 'Claude Code', false), tool('codex', 'Codex', true)] };
          },
        })}
      />,
    );
    expect(view.container.querySelector('[data-login-works-with]')).toBeNull();
    release();
    await settle();
    expect(view.container.querySelector('[data-login-works-with]')?.textContent).toBe(
      'Works with: Codex and Claude Code',
    );
    await view.unmount();
  });

  it('still names the tools when Runtimes is off or answers in a shape it does not know', async () => {
    const off = await mount(<WorksWith login={login()} client={scripted({})} />);
    await settle();
    expect(off.container.querySelector('[data-login-works-with]')?.textContent).toBe('Works with: Claude Code');
    await off.unmount();
    const odd = await mount(<WorksWith login={login()} client={scripted({ [MACHINE]: { tools: 'none' } })} />);
    await settle();
    expect(odd.container.querySelector('[data-login-works-with]')?.textContent).toBe('Works with: Claude Code');
    await odd.unmount();
  });

  it('draws nothing after it is unmounted before the answer', async () => {
    const view = await mount(<WorksWith login={login()} client={scripted({ [MACHINE]: { tools: [] } })} />);
    await view.unmount();
    await settle();
    expect(view.container.querySelector('[data-login-works-with]')).toBeNull();
  });
});
