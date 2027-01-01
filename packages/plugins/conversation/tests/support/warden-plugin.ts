import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { ConversationPort } from '../../contract/index.ts';

/**
 * A stand-in for Ferretry's Warden: a plugin with the Warden's real manifest id that needs the Conversation port, so a
 * test takes the port AS the Warden (`host.provided(ConversationPort, 'warden')`) the way the kernel builds it for that
 * plugin. The id is written out here, not read from the constant under test.
 */
export const wardenStandIn = standIn('warden', 'Warden (fake)');

/** The same for Ferretry's Agenda, the one that may leave a note for a ferret's next message. */
export const agendaStandIn = standIn('agenda', 'Agenda (fake)');

/** The same for Git accounts, whose word about a ferret's account waits for its next message. */
export const gitAccountsStandIn = standIn('git-accounts', 'Git accounts (fake)');

function standIn(id: string, title: string) {
  return implementDaemon(
    definePlugin({
      id,
      title,
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      needs: { conversation: ConversationPort },
    }),
    { build: () => ({}) },
  );
}
