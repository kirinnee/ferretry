import { ferretInventory } from '../dialogs.ts';
import { WardenInboxFix } from '../lib/inbox-fix.ts';
import { stateAllows } from '../lib/interactive-gate.ts';
import type { WardenContext, WardenBindings } from './shared.ts';
import type { WardenFeature } from './types.ts';

function register({
  kernel,
  ferrets,
  fleetNow,
  late,
}: Pick<WardenContext, 'kernel' | 'ferrets' | 'fleetNow'> & {
  readonly late: Pick<WardenBindings, 'autoMove' | 'dialogClear' | 'screenState'>;
}) {
  // ── stuck queues: the screen that holds a queue is fixed by the fix that already exists for it (`inbox-fix.ts`) ─────
  // Called from the sweep's once-per-episode unstick step. The dialog clear and its screen reader are built by the prompts
  // feature, later than the sweep: they are read when a fix is made, never when this is wired.
  const inboxFix = new WardenInboxFix({
    dialog: async sessionId =>
      (await ferretInventory(ferrets, fleetNow)).dialogs.find(watched => watched.sessionId === sessionId),
    // The same reads the dialog clear makes for a ferret a person drives (terminal, own pane, page, typing): not idle is held.
    held: async sessionId =>
      stateAllows(await late.screenState(sessionId).catch(() => 'unknown')) === 'press'
        ? undefined
        : 'a person may hold its screen, or it could not be read',
    clear: async watched => (await late.dialogClear.clear([watched])).cleared > 0,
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
