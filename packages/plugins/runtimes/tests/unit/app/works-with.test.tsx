import { describe, expect, it } from 'bun:test';
import { createElement, type FunctionComponent } from 'react';
import type { LiveRuntimesClient } from '../../../app/lib/client.ts';
import { createWorksWithPanel, worksWithWords } from '../../../app/views/works-with.tsx';
import { interact, mount } from '../support/dom.ts';

const tool = (harness: string, label: string, installed: boolean) => ({ harness, label, installed });

const settle = (): Promise<void> => interact(() => new Promise(resolve => setTimeout(resolve, 10)));

/** The line for these harness keys, over a machine read that answers as `answer` does. */
const line = async (harnesses: unknown, answer: () => Promise<unknown>) => {
  const client = { call: answer } as unknown as LiveRuntimesClient;
  const Panel = createWorksWithPanel(client) as FunctionComponent<Record<string, unknown>>;
  const view = await mount(createElement(Panel, { harnesses }));
  return { ...view, words: () => view.container.querySelector('[data-login-works-with]')?.textContent };
};

describe('worksWithWords', () => {
  const both = ['claude-code', 'codex'];

  it('names one tool alone, and two with "and"', () => {
    expect(worksWithWords(['codex'], [])).toBe('Codex');
    expect(worksWithWords(both, [])).toBe('Claude Code and Codex');
  });

  it('names only the tools on this machine, as the machine labels them; with none here, what the login needs', () => {
    const tools = [tool('claude-code', 'Claude Code CLI', false), tool('codex', 'Codex CLI', true)];
    expect(worksWithWords(both, tools)).toBe('Codex CLI');
    expect(worksWithWords(both, [tool('codex', 'Codex CLI', false)])).toBe('Claude Code and Codex CLI');
  });

  it('names three, then counts the rest, but never hides a single one behind "1 more"', () => {
    const keys = ['a', 'b', 'c', 'd', 'e'];
    const tools = keys.map(key => tool(key, key.toUpperCase(), true));
    const many = (count: number) => worksWithWords(keys.slice(0, count), tools);
    expect(many(3)).toBe('A, B and C');
    expect(many(4)).toBe('A, B, C and D');
    expect(many(5)).toBe('A, B, C and 2 more');
  });
});

describe('the works-with panel', () => {
  it('draws nothing until the machine has answered, then the line with the installed tool', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const view = await line(['claude-code', 'codex'], async () => {
      await gate;
      return { tools: [tool('claude-code', 'Claude Code', false), tool('codex', 'Codex', true)] };
    });
    expect(view.words()).toBeUndefined();
    release();
    await settle();
    expect(view.words()).toBe('Works with: Codex');
    await view.unmount();
  });

  it('still names the tools when the machine cannot be read, and draws nothing for props it does not know', async () => {
    const down = await line(['claude-code'], async () => {
      throw new Error('no answer');
    });
    await settle();
    expect(down.words()).toBe('Works with: Claude Code');
    await down.unmount();
    const odd = await line('claude-code', async () => ({ tools: [] }));
    await settle();
    expect(odd.words()).toBeUndefined();
    await odd.unmount();
  });

  it('draws nothing after it is unmounted before the answer', async () => {
    const view = await line(['claude-code'], async () => ({ tools: [] }));
    await view.unmount();
    await settle();
    expect(view.words()).toBeUndefined();
  });
});
