import { type DestinationDecl, destinationCommands } from '@ferretry/app';

/** Asks' place in the command bar (`shell.commands`): the Requests page: what a ferret or this machine is standing still for. */
export const asksCommands = destinationCommands('asks', [
  {
    screen: 'asks',
    label: 'Requests',
    description: 'Answer what your ferrets and this machine are waiting on',
    keywords: ['requests', 'asks', 'answer', 'approve', 'permission', 'code', 'sign-in', 'waiting'],
    order: 11,
  },
] satisfies readonly DestinationDecl[]);
