import { describe, expect, test } from 'bun:test';
import { ProjectToolsFileSchema, type ProjectToolsFile } from '../../contract/index.ts';
import { actsLoosens } from '../../contract/tool-acts/loosen.ts';
import {
  decide,
  isGuardedProgram,
  loosenedActs,
  ROW_START,
  settingOf,
  ToolActsSchema,
} from '../../contract/tool-acts/rows.ts';

const file = (acts?: Record<string, string>): ProjectToolsFile =>
  ProjectToolsFileSchema.parse({
    tools: {
      kubectl: {
        installs: {
          work: {
            secrets: {},
            signIn: 'ok',
            addedAt: '2026-12-28T10:00:00.000Z',
            ...(acts === undefined ? {} : { acts }),
          },
        },
      },
    },
  });

describe('rows of a tool with a login', () => {
  test('the start: looks go, everything else asks', () => {
    expect(ROW_START).toEqual({ look: 'on', change: 'ask', unknown: 'ask', keys: 'ask', delete: 'ask' });
    expect(decide('look', undefined)).toBe('run');
    for (const kind of ['change', 'keys', 'delete', 'unknown'] as const) expect(decide(kind, undefined)).toBe('ask');
  });

  test('a person can turn a row off, or look at it as Ask me', () => {
    expect(decide('look', { look: 'off' })).toBe('off');
    expect(decide('look', { look: 'ask' })).toBe('ask');
    expect(decide('change', { change: 'on' })).toBe('run');
    expect(settingOf('delete', { change: 'on' })).toBe('ask');
  });

  test('keys, delete and an unknown word can never be On', () => {
    for (const kind of ['keys', 'delete', 'unknown'])
      expect(ToolActsSchema.safeParse({ [kind]: 'on' }).success).toBe(false);
    expect(ToolActsSchema.safeParse({ keys: 'ask', delete: 'off', change: 'on', look: 'off' }).success).toBe(true);
    expect(ToolActsSchema.safeParse({ nonsense: 'on' }).success).toBe(false);
  });

  test('only the seven programs with a login are guarded', () => {
    for (const program of ['kubectl', 'helm', 'argocd', 'aws', 'gcloud', 'az', 'terraform'])
      expect(isGuardedProgram(program)).toBe(true);
    for (const program of ['git', 'tmux', 'jq', 'gh', 'curl', 'kubectl2'])
      expect(isGuardedProgram(program)).toBe(false);
  });

  test('a loosening is named row by row, and a deleted line counts at its start value', () => {
    expect(loosenedActs({ change: 'ask' }, { change: 'on' }, 'x')).toEqual([
      '"Change things" goes from Ask me to On for x',
    ]);
    expect(loosenedActs({ look: 'off' }, undefined, 'x')).toEqual(['"Look at things" goes from Off to On for x']);
    expect(loosenedActs({ change: 'on' }, { change: 'ask' }, 'x')).toEqual([]);
    expect(loosenedActs(undefined, undefined, 'x')).toEqual([]);
    expect(loosenedActs({ keys: 'off' }, { keys: 'ask' }, 'x')).toEqual([
      '"Read passwords and keys" goes from Off to Ask me for x',
    ]);
  });

  test('a write of the tools file is held when it loosens a row of an install', () => {
    expect(actsLoosens(file({ change: 'ask' }), file({ change: 'on' }))).toEqual([
      '"Change things" goes from Ask me to On for ferrets using kubectl · work',
    ]);
    expect(actsLoosens(undefined, file())).toEqual([]);
    expect(actsLoosens(file(), file({ change: 'on' }))).toHaveLength(1);
    expect(actsLoosens(file({ look: 'off' }), file())).toHaveLength(1);
    expect(actsLoosens(file({ change: 'on' }), file({ change: 'off' }))).toEqual([]);
    // taking an install out (to put it back at the start values) loosens what the person had chosen tighter
    expect(actsLoosens(file({ look: 'off' }), undefined)).toEqual([
      '"Look at things" goes from Off to On for ferrets using kubectl · work',
    ]);
    expect(actsLoosens(file({ change: 'on' }), undefined)).toEqual([]);
    expect(actsLoosens(file(), undefined)).toEqual([]);
  });
});
