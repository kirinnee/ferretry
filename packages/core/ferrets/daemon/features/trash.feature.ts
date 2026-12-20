import { ApiError, jsonResponse, type FerretId } from '@ferretry/kernel/contract';
import { ferretOf } from '@ferretry/core-gate/contract';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { milliseconds } from '@ferretry/std';
import { TrashPathsRequestSchema, type TrashPathsAnswer } from '../../contract/trash.ts';
import { parseBody } from '../lib/http/body.ts';
import { StateManagedWorktreeRegistry } from '../adapters/worktrees/state-registry.ts';
import { kernelTrash } from '../adapters/safe-trash.ts';
import { trashCollection } from '../adapters/trash-collection.ts';
import { trashPaths } from '../lib/trash-paths.ts';
import type { FerretsFeature } from './types.ts';

export default {
  id: 'trash',
  register({ kernel, registry, ready }) {
    const worktrees = new StateManagedWorktreeRegistry(kernel.state);
    const collection = trashCollection();
    kernel.lifecycle.onStop(async () => await collection.idle());
    const remove = async (ferret: FerretId, paths: readonly string[]) => {
      await ready();
      const recorded = registry.get(ferret);
      if (recorded === undefined || recorded.state === 'stopped')
        throw new Error('fy rm needs a live ferret’s own work folder');
      const managed = (await worktrees.read()).worktrees.find(
        row =>
          (row.path === recorded.folder || join(row.path, row.relativeCwd) === recorded.folder) &&
          row.origin !== 'adopted' &&
          row.removedAt === undefined &&
          row.removalStartedAt === undefined &&
          row.pendingMove === undefined,
      );
      if (managed === undefined) throw new Error('fy rm works only in your own work folder made by Ferretry');
      const current = async () => {
        const live = registry.get(ferret);
        const still = (await worktrees.read()).worktrees.find(row => row.path === managed.path);
        if (
          live === undefined ||
          live.state === 'stopped' ||
          live.folder !== recorded.folder ||
          JSON.stringify(still) !== JSON.stringify(managed)
        )
          throw new Error('the ferret or work folder changed');
      };
      const ports = await kernelTrash({
        root: kernel.roots.root('work', { ferret }),
        imports: folder => kernel.roots.root('imports', { subfolder: folder }),
        managed,
        spawn: kernel.spawn,
        current,
        nowMs: () => kernel.clock.nowMs(),
        batch: () => `${String(kernel.clock.nowMs())}-${randomUUID().replaceAll('-', '')}`,
        skippedCollection: () => kernel.log?.info('ferrets.trash_collection_skipped'),
        pause: async () => await kernel.clock.sleep(milliseconds(0)),
        stopping: () => kernel.lifecycle.stopping(),
      });
      let answer: TrashPathsAnswer;
      try {
        answer = await trashPaths(ports, paths);
      } catch (error) {
        await ports.close();
        throw error;
      }
      // The answer goes first; old trash is collected after it, off this request (the ports close when it ends).
      collection.start(
        managed.path,
        async () => await ports.collect(),
        async () => await ports.close(),
      );
      return answer;
    };
    return {
      port: { trashPaths: remove },
      routes: {
        'POST /v1/worktrees/trash': async call => {
          const caller = call.credential?.tokenClass === 'ferret' ? ferretOf(call) : undefined;
          if (caller === undefined)
            throw new ApiError(
              403,
              'fy rm needs your ferret session credential; no work folder was selected',
              'ferret_required',
            );
          const request = await parseBody(call.request, TrashPathsRequestSchema);
          try {
            return jsonResponse(await remove(caller, request.paths));
          } catch (error) {
            throw new ApiError(
              409,
              error instanceof Error ? error.message : 'the paths could not be proved safe',
              'trash_refused',
            );
          }
        },
      },
    };
  },
} satisfies FerretsFeature;
