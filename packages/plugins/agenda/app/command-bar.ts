import { type DestinationDecl, destinationCommands } from '@ferretry/app';

/**
 * Agenda's place in the command bar (`shell.commands`): the one Inbox (the page without an Agenda stands in the same entry, `nav.insteadOf`).
 */
export const agendaCommands = destinationCommands('agenda', [
  {
    screen: 'agenda',
    label: 'Inbox',
    description: 'Everything your ferrets are waiting on you for, across every machine',
    keywords: ['inbox', 'agenda', 'attention', 'asks', 'questions', 'waiting', 'unread'],
    order: 10,
  },
] satisfies readonly DestinationDecl[]);
