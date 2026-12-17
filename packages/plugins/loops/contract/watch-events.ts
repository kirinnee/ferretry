import { CardIdSchema } from '@ferretry/plugin-board/contract';
import { defineEvent } from '@ferretry/kernel/contract';
import { z } from 'zod';

/**
 * A watch now runs on a task (published once the start was stored, never for a refused one or a replayed request). Board brings the
 * task's topic back if it was archived: a watch that still runs keeps the topic it hangs on.
 */
export const LoopsWatchStartedV1 = defineEvent('loops.v1.watch-started', z.strictObject({ task: CardIdSchema }));
