import { defineEvent } from '@ferretry/kernel/contract';
import { z } from 'zod';

// This bundle runs in the opaque frame, where schema parsing must not generate code.
z.config({ jitless: true });
const payload = z.object({ n: z.number() });
Reflect.set(globalThis, '__pluginFrameEvents', {
  tick: defineEvent('evil.tick', payload),
  other: defineEvent('board.changed', payload),
});
