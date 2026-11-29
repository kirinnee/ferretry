import { describe, expect, it } from 'bun:test';
import type { HarnessFacts, HarnessRuntimeDescriptor } from '@ferretry/core-ferrets/contract';
import { registeredTools } from '../../daemon/lib/registered-tools.ts';

const facts = (displayName: string) => ({ displayName }) as HarnessFacts;

describe('registeredTools', () => {
  it('lists every registered tool in its own words, and marks the one whose CLI holds the machine sign-in', () => {
    const names: Record<string, string> = {
      'claude-code': 'Claude Code',
      copilot: 'GitHub Copilot',
      antigravity: 'Google Antigravity',
    };
    const tools = registeredTools({
      harnesses: () => ['claude-code', 'copilot', 'antigravity'],
      harnessFacts: key => (names[key] === undefined ? undefined : facts(names[key])),
      harnessRuntime: key => (key === 'antigravity' ? ({ signIn: 'machine' } as HarnessRuntimeDescriptor) : undefined),
    });
    expect(tools).toEqual([
      { key: 'claude-code', label: 'Claude Code' },
      { key: 'copilot', label: 'GitHub Copilot' },
      { key: 'antigravity', label: 'Google Antigravity', machine: true },
    ]);
  });

  it('leaves out a tool whose facts the registry cannot give, and answers none when Ferrets is off or throws', () => {
    expect(
      registeredTools({ harnesses: () => ['mystery'], harnessFacts: () => undefined, harnessRuntime: () => undefined }),
    ).toEqual([]);
    expect(registeredTools(undefined)).toEqual([]);
    expect(
      registeredTools({
        harnesses: () => {
          throw new Error('off');
        },
        harnessFacts: () => undefined,
      }),
    ).toEqual([]);
  });
});
