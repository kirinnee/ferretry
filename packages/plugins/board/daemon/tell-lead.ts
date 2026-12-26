import { AskConflictError, type AsksApiV2 } from '@ferretry/core-asks/contract/v2';

/** Sends one line to the ferret of a task, in the owner's voice: it starts a stopped one, so whoever calls it has asked first whether it may. */
export type TellLead = (lead: string, line: string, sendId: string) => Promise<void>;

/** The board's ONE way to Asks' `tell` (its outbox: one row per send id, kept across restarts); nothing when this Asks cannot tell. */
export const tellLead = (asks: Partial<Pick<AsksApiV2, 'tell'>>): TellLead | undefined => {
  const { tell } = asks;
  if (tell === undefined) return undefined;
  return async (lead, line, sendId) => {
    try {
      await tell(lead, line, sendId);
    } catch (error) {
      // The same send id with other words (another lead, the dispatch switch turned between the first try and a replay) is refused by Asks for
      // good, and it means the line is ALREADY stored: that is told, not "try again" (which would hold every answer of the owner's behind it).
      if (!(error instanceof AskConflictError)) throw error;
    }
  };
};
