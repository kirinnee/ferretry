import { err } from '@ferretry/std';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { ConversationApi, ConversationCaller } from './port.ts';

/** The one consumer that may speak as Ferretry's Warden, or press a ferret's composer through the port. */
export const WARDEN_PLUGIN = 'warden';

/** The one consumer that may speak as Ferretry's Agenda (its turn-end nudge). */
export const AGENDA_PLUGIN = 'agenda';

/** The one consumer that may speak as the loops runner (a round's wake or nudge). */
export const LOOPS_PLUGIN = 'loops';

/** The one consumer that may speak as the Board (a reminder, an alert, a red-PR notice); it never starts a stopped ferret. */
export const BOARD_PLUGIN = 'board';

/** The one consumer besides Agenda that may leave a switch's note for a ferret's next message (`{ kind: 'agenda', delivery: 'with-next' }`, and nothing else of Agenda's voice). */
export const TOPICS_PLUGIN = 'topics';

/** The plugin that leaves the note that the writing prompt changed (not exported: no part but Writing has a line of its own in Agenda's voice). */
const WRITING_CONSUMER = 'writing';

/** The one consumer that may send Terminals' notice (a terminal the owner closed). */
export const TERMINALS_PLUGIN = 'terminals';

/** The one consumer that may send Git accounts' notice (the account of a ferret that runs was taken away). */
export const GIT_ACCOUNTS_PLUGIN = 'git-accounts';

/**
 * Conversation as ONE consumer sees it (§7.4): the kernel builds this once per plugin that needs the port
 * (`perNeeder`), from that plugin's manifest id, so the id is not something a caller passes or can swap for another's.
 *
 * - `{ kind: 'agenda' }` on `send` is accepted only from Agenda's own plugin, by the same rule.
 * - `{ kind: 'loops' }` on `send` is accepted only from the loops plugin, by the same rule.
 * - `{ kind: 'terminals' }` on `send` is accepted only from the terminals plugin, by the same rule.
 * - `{ kind: 'git-accounts' }` on `send` is accepted only from the git-accounts plugin, by the same rule.
 * - `{ kind: 'board' }` on `send` is accepted only from the board plugin, by the same rule.
 * - `{ kind: 'warden' }` on `send` and `resubmitStuck` is accepted only from the Warden's own plugin. Any other
 *   consumer naming it is refused `forbidden` BEFORE the core is called, so nothing is typed, recorded or read, and a
 *   plugin can never have its words ledgered as the daemon's.
 * - `pendingToolUse` (the command of the shell call a ferret waits on) is the Warden's alone; any other consumer's view
 *   has no such member.
 * - `cancelSend`, `enterSend` and `composer` are the Warden's alone. They type into, or cancel typing in, a ferret's
 *   pane on the person's behalf, and the route's `terminal.use` gate is a gate on a ROUTE CALL that a port consumer
 *   does not carry; no other consumer needs them, so no other consumer gets them. Their shapes do not change.
 *
 * Every other member is the core's, unchanged. The refusals say what is refused and never quote anything.
 */
export function conversationFor(consumer: string, core: ConversationApi): ConversationApi {
  const warden = consumer === WARDEN_PLUGIN;
  const agenda = consumer === AGENDA_PLUGIN;
  // Work and Topics leave their switch's note the same way Agenda does; any other word in Agenda's voice stays Agenda's own.
  // Writing leaves the line that its prompt changed the same way (no turn, and none for a ferret that rests).
  const noteCarrier =
    agenda || consumer === BOARD_PLUGIN || consumer === TOPICS_PLUGIN || consumer === WRITING_CONSUMER;
  const loops = consumer === LOOPS_PLUGIN;
  const terminals = consumer === TERMINALS_PLUGIN;
  const board = consumer === BOARD_PLUGIN;
  const gitAccounts = consumer === GIT_ACCOUNTS_PLUGIN;
  const resubmit = core.resubmitStuck?.bind(core);
  // A tool call's input is the Warden's alone: any other consumer's view has no `pendingToolUse` at all.
  const { pendingToolUse: _pending, ...shared } = core;
  const pending = core.pendingToolUse?.bind(core);
  const refused = (what: string) => err({ code: 'forbidden', message: `only Ferretry's Warden may ${what}` });
  return {
    ...shared,
    ...(warden && pending !== undefined ? { pendingToolUse: pending } : {}),
    send: (ferret, caller, request) =>
      caller.kind === 'warden' && !warden
        ? Promise.resolve(refused('speak as the Warden'))
        : caller.kind === 'agenda' && !(agenda || (noteCarrier && caller.delivery === 'with-next'))
          ? Promise.resolve(err({ code: 'forbidden', message: "only Ferretry's Agenda may speak as the Agenda" }))
          : caller.kind === 'loops' && !loops
            ? Promise.resolve(
                err({ code: 'forbidden', message: 'only the loops plugin may speak as the loops runner' }),
              )
            : caller.kind === 'terminals' && !terminals
              ? Promise.resolve(err({ code: 'forbidden', message: 'only the terminals plugin may speak as Terminals' }))
              : caller.kind === 'board' && !board
                ? Promise.resolve(err({ code: 'forbidden', message: 'only the board plugin may speak as the Board' }))
                : caller.kind === 'git-accounts' && !gitAccounts
                  ? Promise.resolve(
                      err({ code: 'forbidden', message: 'only the git-accounts plugin may speak as Git accounts' }),
                    )
                  : core.send(ferret, caller, request),
    ...(resubmit === undefined
      ? {}
      : {
          resubmitStuck: (ferret: FerretId, caller: ConversationCaller, sendId: string) =>
            warden ? resubmit(ferret, caller, sendId) : Promise.resolve(refused('re-submit a stuck send')),
        }),
    cancelSend: (ferret, sendId) =>
      warden ? core.cancelSend(ferret, sendId) : Promise.resolve(refused("cancel a send's typing through the port")),
    enterSend: (ferret, sendId) =>
      warden ? core.enterSend(ferret, sendId) : Promise.resolve(refused('press Enter for a send through the port')),
    composer: (ferret, action, draft) =>
      warden
        ? core.composer(ferret, action, draft)
        : Promise.resolve(refused("act on a ferret's composer through the port")),
  };
}
