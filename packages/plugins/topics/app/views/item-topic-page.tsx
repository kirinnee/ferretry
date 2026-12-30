/**
 * One page of a topic inside an item of the Agenda (`agenda.item-topic-page`), drawn exactly as the topic's own page draws it, and at the
 * right of its first line the way to the whole topic, open on this same page. An item covers the chat, so on a phone the press goes to the chat with the topic open beside it, and Back
 * brings the item again; on a window with room for the side column the topic opens as a tab of that column and the item stays; an item that stands beside the chat already leaves the chat where it is.
 */
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { topicReference } from '@ferretry/core-asks/contract/v2';
import { isItemTopicPageSlotProps } from '../../contract/index.ts';
import { TopicTabBody } from '../features/topic-tab-body.tsx';
import {
  Button,
  daemonOfClient,
  showTopicHere,
  topicAddress,
  TopicMark,
  useOverlayOwnChat,
  useQuoteSource,
  useRouter,
  useSheetBesideOwnChat,
} from '../shell.ts';

export function createItemTopicPage(client: PluginClient) {
  const daemon = daemonOfClient(client);
  return function ItemTopicPage(props: PanelProps) {
    const { navigate } = useRouter();
    const covers = useOverlayOwnChat() !== undefined;
    const shown = isItemTopicPageSlotProps(props) ? props.subject : undefined;
    // An item beside its own chat's side column leaves the item where it is: the topic opens as a tab there, the way a pressed \`&F1\` does.
    const stays = useSheetBesideOwnChat(daemon, isItemTopicPageSlotProps(props) ? props.lead : undefined);
    // Words marked on this page are the topic's, not the item's it stands in.
    const quoted = useQuoteSource(
      daemon === undefined || shown === undefined ? undefined : { daemon, token: topicReference(shown) },
    );
    if (!isItemTopicPageSlotProps(props)) return null;
    const { subject: topic, lead } = props;
    const page = props.tab.id;
    const open = (): void => {
      if (daemon === undefined || topic === undefined) return;
      if ((!covers || stays) && lead !== undefined && showTopicHere({ daemon, ferret: lead, topic, page })) return;
      navigate(topicAddress({ daemon, ferret: lead, topic, page }));
    };
    return (
      <div className="fy-topic-part" ref={quoted}>
        {daemon === undefined || topic === undefined ? null : (
          <Button className="fy-topic__open" data-open-topic={topic} onClick={open} type="button" variant="quiet">
            <TopicMark /> Open topic
          </Button>
        )}
        <TopicTabBody
          client={client}
          daemon={daemon}
          docKey={props.docKey}
          lead={lead}
          tab={props.tab}
          tabs={props.tabs}
        />
      </div>
    );
  };
}
