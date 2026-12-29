/**
 * THE SSH KEY REQUEST CARD OF THE REQUESTS MODAL, as pure words (W3-3b): which ferret wants to ssh to which server, what a yes
 * covers and what each answer means. Every word is a fact the daemon told this app (the card's ferret and `user@host`), never the
 * ask's own text and never the account or the key: agenda text is every ferret's, and the account's name is the owner's.
 */
import type { SshGrantAnswerView, SshGrantCardView } from '../../contract/routes/index.ts';
import type { RequestFacts } from './sign-in-request.ts';

export const SSH_REQUEST_TITLE = 'SSH key request';
export const SSH_YES = 'Allow this key';
export const SSH_NO = 'No';

/** The header every card opens with: the ferret, then where it wants to go. */
export const sshFacts = (card: SshGrantCardView, ferretName: string): RequestFacts => ({
  ferret: ferretName,
  site: card.target,
});

export const sshLead = (card: SshGrantCardView, ferretName: string): string =>
  `${ferretName} wants to ssh to ${card.target} with an SSH key this machine holds.`;

/** What a yes lets it do: this server only, for as long as the daemon keeps the yes. */
export const sshScope = (card: SshGrantCardView, ferretName: string): string =>
  `A yes lets ${ferretName} use the key for ${card.target} and no other server, until it stops or 8 hours pass. It can never read the key.`;

export function sshAnswerOutcome(answer: SshGrantAnswerView): { readonly words: string; readonly done: boolean } {
  switch (answer.kind) {
    case 'granted':
      return { words: 'Yes. The ferret can ssh there.', done: true };
    case 'declined':
      return { words: 'No. Nothing was granted.', done: true };
    case 'changed':
      return { words: 'This request changed while you looked at it. Nothing was granted. Read it again.', done: false };
    case 'no-card':
      return { words: 'This request has ended.', done: true };
  }
}
