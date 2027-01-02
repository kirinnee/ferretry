import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { AsksWardenAgenda } from './asks.ts';
import {
  type DialogInventory,
  type DialogNotice,
  type DialogNoticePort,
  dialogNoticeRef,
  isCommandScreen,
  isTeachable,
  isTerminalStatus,
  permissionAsDialog,
  teachSentence,
  type WardenFleetSession,
  WatchedDialogSchema,
  WARDEN_LABEL,
  type WaitRead,
  type WatchedDialog,
} from './lib/index.ts';

/**
 * Every ferret parked on a harness dialog right now, read through Ferrets' own `prompt` (the dialog its turn watch
 * recorded, masked). A warden's own ferrets and a finished one are not looked at; a ferret Ferrets cannot answer for,
 * or whose dialog does not read as one, shows none. Throws only when the fleet itself cannot be read.
 */
export async function ferretDialogs(
  ferrets: Pick<FerretsApi, 'prompt'>,
  fleet: () => Promise<readonly WardenFleetSession[]>,
): Promise<readonly WatchedDialog[]> {
  return (await ferretInventory(ferrets, fleet)).dialogs;
}

/**
 * The same read, with the ferrets whose prompt could NOT be read named apart from the ones that showed none: a failed read is not
 * "no prompt", so whatever the Warden saved of such a ferret's prompt (its key attempts) is kept, not erased.
 */
export async function ferretInventory(
  ferrets: Pick<FerretsApi, 'prompt'>,
  fleet: () => Promise<readonly WardenFleetSession[]>,
): Promise<DialogInventory> {
  const watched = (await fleet()).filter(
    session => session.config.label !== WARDEN_LABEL && !isTerminalStatus(session.state.status),
  );
  const unreadable: string[] = [];
  const found = await Promise.all(
    watched.map(async (session): Promise<WatchedDialog | undefined> => {
      const prompt = await ferrets.prompt?.(session.config.id as FerretId).catch(() => {
        unreadable.push(session.config.id);
        return undefined;
      });
      // Ferrets answers `{ unreadable: true }` (never `{}`) when it could not read the ferret's state: that is a read that failed too.
      if (prompt?.unreadable === true) unreadable.push(session.config.id);
      const screen = WatchedDialogSchema.safeParse(prompt?.dialog);
      const dialog = screen.success ? screen.data : permissionAsDialog(prompt?.permissionRequest);
      if (dialog === undefined) return undefined;
      return {
        sessionId: session.config.id,
        name: session.config.teammate ?? session.config.label ?? session.config.id,
        ...(session.config.harness === undefined ? {} : { harness: session.config.harness }),
        mode: session.config.mode,
        dialog,
        ...(screen.success && isCommandScreen(prompt?.dialog) ? { commandScreen: true as const } : {}),
      };
    }),
  );
  return { dialogs: found.filter((each): each is WatchedDialog => each !== undefined), unreadable };
}

/** The dialog notice port over the Warden's agenda: a plain notice on the ferret's own board, closed with its episode. */
export function agendaDialogNotices(agenda: Pick<AsksWardenAgenda, 'noticeOutcome' | 'closeNotice'>): DialogNoticePort {
  return {
    raise: async (notice: DialogNotice) => {
      const { write } = await agenda.noticeOutcome(notice.sessionId, {
        sourceRef: notice.ref,
        subject: notice.subject,
        why: notice.why,
        howToResolve: isTeachable(notice.context)
          ? `${notice.howToResolve} ${teachSentence(notice.sessionId)}`
          : notice.howToResolve,
        context: notice.context,
      });
      return write === 'refreshed' ? 'unchanged' : write;
    },
    clear: async (sessionId, ref) => {
      await agenda.closeNotice(sessionId, ref);
    },
  };
}

/**
 * What one dialog's wait reads as over Asks, as two facts read APART: the state of the Warden's own notice for it (by its key, which
 * still answers when the board search does not), and whether Conversation's ask for THIS dialog is open (the card Conversation draws for a
 * `permission` prompt is `permission`, every other screen is a `dialog`). A failed ask read leaves `asked` undefined and cannot hide an
 * owner's dismissal. It THROWS only when the notice cannot be read, which the watch takes as "unknown", never as an answer.
 */
export function dialogWait(
  agenda: Pick<AsksWardenAgenda, 'conversationAskOpen' | 'noticeStanding'>,
): (watched: WatchedDialog) => Promise<WaitRead> {
  return async watched => {
    const notice = await agenda.noticeStanding(watched.sessionId, dialogNoticeRef(watched.dialog.id));
    const kind = watched.dialog.kind === 'permission' ? 'permission' : 'dialog';
    const asked = await agenda.conversationAskOpen(watched.sessionId, kind, watched.dialog.id).catch(() => undefined);
    return { asked, notice };
  };
}
