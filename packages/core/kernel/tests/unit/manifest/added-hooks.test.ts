import { describe, expect, test } from 'bun:test';
import { AddedCommandSchema, AddedJobSchema, AddedToolSchema } from '../../../contract/added-commands.ts';
import type { Manifest, ToolDecl } from '../../../manifest/types.ts';
import { LayoutNodeSchema, type LayoutNode } from '../../../manifest/ui-hooks.ts';

describe('added plugin manifest contract', () => {
  test('layout views select a screen or panel, including nested splits', () => {
    const tree = {
      kind: 'split',
      axis: 'row',
      children: [
        { node: { kind: 'view', plugin: 'standup', view: 'today', surface: 'screen' } },
        { weight: 2, node: { kind: 'view', plugin: 'standup', view: 'notes', surface: 'panel' } },
      ],
    } as const satisfies LayoutNode;
    expect(LayoutNodeSchema.parse(tree)).toEqual(tree);
  });

  test('layout views refuse a missing or unknown surface at any depth', () => {
    const view = { kind: 'view', plugin: 'standup', view: 'today' };
    for (const surface of [undefined, 'terminal', null]) {
      const node = { ...view, surface };
      expect(LayoutNodeSchema.safeParse(node).success).toBe(false);
      expect(LayoutNodeSchema.safeParse({ kind: 'split', axis: 'column', children: [{ node }] }).success).toBe(false);
    }
  });

  test('declares tool input schema, recurring jobs and optional Linux limits as data', () => {
    const declarations = {
      jobs: [{ id: 'poll', everyMs: 1000 }],
      osLimits: true,
      limits: { memoryMiB: 512, folders: [{ path: '/srv/reports', write: false }] },
    } as const satisfies Pick<Manifest, 'jobs' | 'osLimits' | 'limits'>;
    const tool = { name: 'standup_read', summary: 'Read', inputSchema: { type: 'object' } } as const satisfies Pick<
      ToolDecl,
      'name' | 'summary' | 'inputSchema'
    >;

    expect(AddedToolSchema.parse(tool).inputSchema).toEqual({ type: 'object' });
    expect(AddedJobSchema.parse(declarations.jobs[0])).toEqual({ id: 'poll', everyMs: 1000 });
  });

  test('tool discovery has an empty-object schema by default and refuses executable data', () => {
    expect(AddedToolSchema.parse({ name: 'standup_read', summary: 'Read' }).inputSchema).toEqual({
      type: 'object',
      properties: {},
    });
    expect(
      AddedToolSchema.safeParse({ name: 'standup_read', summary: 'Read', inputSchema: { validate: () => true } })
        .success,
    ).toBe(false);
    expect(AddedToolSchema.safeParse({ name: 'Bad/name', summary: 'Read' }).success).toBe(false);
  });

  test('bounds recurring jobs and refuses extra executable fields', () => {
    for (const everyMs of [0, 999, 1000.5, 86_400_001])
      expect(AddedJobSchema.safeParse({ id: 'poll', everyMs }).success).toBe(false);
    expect(AddedJobSchema.safeParse({ id: 'poll', everyMs: 86_400_000 }).success).toBe(true);
    expect(AddedJobSchema.safeParse({ id: 'poll', everyMs: 1000, run: 'code' }).success).toBe(false);
  });

  test('discovers command arguments and flags without executing plugin code', () => {
    expect(AddedCommandSchema.parse({ verb: 'x-standup today', summary: 'Read today' })).toEqual({
      verb: 'x-standup today',
      summary: 'Read today',
      args: [],
      options: [],
    });
    expect(AddedCommandSchema.safeParse({ verb: 'x-standup today', summary: '' }).success).toBe(false);
  });
});
