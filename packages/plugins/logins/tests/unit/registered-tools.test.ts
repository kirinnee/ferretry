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

  it('carries the login kinds a tool says it accepts, and none for one that has not said', () => {
    const tools = registeredTools({
      harnesses: () => ['ferretry-free', 'copilot'],
      harnessFacts: key => facts(key),
      harnessRuntime: () => undefined,
      harnessInstall: key => (key === 'ferretry-free' ? { accepts: ['api-key', 'proxy', 'endpoint'] } : undefined),
    });
    expect(tools).toEqual([
      { key: 'ferretry-free', label: 'ferretry-free', accepts: ['api-key', 'proxy', 'endpoint'] },
      { key: 'copilot', label: 'copilot' },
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

describe('a tool whose own plugin signs in from the app', () => {
  it('says so, beside the machine sign-in it may or may not spend now', () => {
    const tools = registeredTools({
      harnesses: () => ['kiro'],
      harnessFacts: () => facts('Kiro'),
      harnessRuntime: () => ({ ownSignIn: true }) as HarnessRuntimeDescriptor,
      harnessInstall: () => ({ accepts: ['api-key'] }),
    });
    expect(tools).toEqual([{ key: 'kiro', label: 'Kiro', ownSignIn: true, accepts: ['api-key'] }]);
  });
});
