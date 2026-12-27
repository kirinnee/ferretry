import { describe, expect, test } from 'bun:test';
import { ToolsInstallRequestSchema, ToolsViewSchema } from '../../contract/index.ts';

const base = { platform: 'linux', manager: 'apt', tools: [], prelude: [], end: [] } as const;

describe('Nix first: the contract only adds', () => {
  test('the request of today (no way) still parses, with a way it parses, a command in it does not', () => {
    expect(ToolsInstallRequestSchema.safeParse({ tools: ['tmux'] }).success).toBe(true);
    expect(ToolsInstallRequestSchema.safeParse({ tools: ['tmux'], way: 'nix' }).success).toBe(true);
    expect(ToolsInstallRequestSchema.safeParse({ tools: ['tmux'], way: 'system' }).success).toBe(true);
    expect(ToolsInstallRequestSchema.safeParse({ tools: ['tmux'], way: 'curl | sh' }).success).toBe(false);
    expect(ToolsInstallRequestSchema.safeParse({ tools: ['tmux'], command: 'id' }).success).toBe(false);
  });

  test('a read of today (no nix block) still parses', () => {
    expect(ToolsViewSchema.safeParse(base).success).toBe(true);
  });

  test('the read carries the Nix look, the per-row ways and the job part', () => {
    const view = {
      ...base,
      nix: {
        there: false,
        ours: false,
        fits: true,
        prelude: [],
        end: [],
        install: { version: '2.36.1', sizeMb: 400 },
        way: 'nix',
      },
      tools: [
        {
          id: 'chrome',
          label: 'Google Chrome',
          use: 'browser pages',
          need: 'recommended',
          state: 'missing',
          from: { nix: 'google', system: 'google' },
          sizeMb: { nix: 1070 },
        },
        {
          id: 'git',
          label: 'git',
          use: 'branches',
          need: 'recommended',
          state: 'missing',
          from: { nix: 'nix', system: 'apt' },
          nixGet: { command: 'nix profile install', from: ['gitMinimal from Nix'], root: false },
          offered: true,
        },
      ],
      job: {
        id: 'tools-1',
        state: 'running',
        tools: [],
        way: 'nix',
        nix: { state: 'left-out', why: 'Nix needs systemd, which this computer does not run.' },
      },
    };
    expect(ToolsViewSchema.safeParse(view).success).toBe(true);
  });

  test('a half Nix, a reason, and a wrong word are told apart', () => {
    const nix = {
      there: false,
      ours: false,
      fits: false,
      reason: 'No room.',
      prelude: [],
      end: [],
      install: { version: '2.36.1', sizeMb: 400 },
      way: 'system',
    };
    expect(ToolsViewSchema.safeParse({ ...base, nix: { ...nix, half: { began: true } } }).success).toBe(true);
    expect(ToolsViewSchema.safeParse({ ...base, nix: { ...nix, way: 'apt' } }).success).toBe(false);
    expect(ToolsViewSchema.safeParse({ ...base, nix: { ...nix, extra: 1 } }).success).toBe(false);
    expect(
      ToolsViewSchema.safeParse({ ...base, job: { id: 'a', state: 'running', tools: [], nix: { state: 'bad' } } })
        .success,
    ).toBe(false);
  });
});
