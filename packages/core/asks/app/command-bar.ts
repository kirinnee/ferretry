import { type DestinationDecl, destinationCommands } from '@ferretry/app';

/** Asks' place in the command bar (`shell.commands`): the "Waiting on you" page, where an ask is answered without Agenda. */
export const asksCommands = destinationCommands('asks', [
  {
    screen: 'asks',
    label: 'Waiting on you',
    description: 'Answer the asks your ferrets are waiting on',
    keywords: ['asks', 'questions', 'answer', 'approve', 'permission', 'waiting'],
    order: 11,
  },
] satisfies readonly DestinationDecl[]);
