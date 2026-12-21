import { ferretInventory } from '../dialogs.ts';
import { WardenInboxFix } from '../lib/inbox-fix.ts';
import type { WardenContext, WardenBindings } from './shared.ts';
import type { WardenFeature } from './types.ts';

function register({
  kernel,
  ferrets,
  fleetNow,
  late,
}: Pick<WardenContext, 'kernel' | 'ferrets' | 'fleetNow'> & {
  readonly late: Pick<WardenBindings, 'autoMove'>;
}) {
  // ── stuck queues: the screen that holds a queue is fixed by the move that already exists for it (`inbox-fix.ts`) ─────
  // Called from the sweep's once-per-episode unstick step. The mover is built by the auto-move feature, earlier than the
  // sweep: it is read when a fix is made, never when this is wired.
  const inboxFix = new WardenInboxFix({
    dialog: async sessionId =>
      (await ferretInventory(ferrets, fleetNow)).dialogs.find(watched => watched.sessionId === sessionId),
    move: async (subject, config, nowMs) => await late.autoMove.relocate(subject, config, nowMs),
    record: (type, data) => kernel.log.info(type, data),
  });
  return { bindings: { inboxFix } };
}

export default {
  id: 'stuck-queues',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;
