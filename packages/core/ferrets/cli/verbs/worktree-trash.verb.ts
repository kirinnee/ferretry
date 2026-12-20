import { resolve } from 'node:path';
import { TrashedWorktreesSchema } from '../../contract/worktree-trash.ts';
import { defineVerbs } from './context.ts';
import { on } from '../lib/verb-io.ts';

const shellPath = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;

export default defineVerbs(({ client, environment, verb, first }) => ({
  'worktree trash': verb(async (invocation, _presenter, io) => {
    const entries = TrashedWorktreesSchema.parse(await client.call('GET /v1/worktrees/trash'));
    io.success(
      on(invocation, 'json')
        ? JSON.stringify(entries, null, 2)
        : entries.length === 0
          ? 'No retained work folders.'
          : entries
              .map(
                entry =>
                  `${entry.path} (${entry.branch}; ${entry.phase}) — restore: fy worktree restore ${shellPath(entry.path)}`,
              )
              .join('\n'),
    );
  }),
  'worktree restore <path>': verb(async (invocation, _presenter, io) => {
    const path = resolve(environment.cwd ?? '/', first(invocation, 'original worktree path'));
    await client.call('POST /v1/worktrees/restore', { body: { path } });
    io.success(`Restored ${path}.`);
  }),
}));
