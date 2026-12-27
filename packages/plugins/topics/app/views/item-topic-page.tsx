/**
 * One page of a topic inside an item of the Agenda (`agenda.item-topic-page`), drawn exactly as the topic's own page draws it, and at the
 * right of its first line the way to the whole topic, open on this same page. An item covers the chat, so from there the press goes to the chat with the topic open beside it, and Back
 * brings the item again; an item that stands beside the chat already leaves the chat where it is.
 */
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { isItemTopicPageSlotProps } from '../../contract/index.ts';
import { TopicTabBody } from '../features/topic-tab-body.tsx';
import {
  Button,
  daemonOfClient,
  showTopicHere,
  topicAddress,
  TopicMark,
  useOverlayOwnChat,
  useRouter,
} from '../shell.ts';

export function createItemTopicPage(client: PluginClient) {
  const daemon = daemonOfClient(client);
  return function ItemTopicPage(props: PanelProps) {
    const { navigate } = useRouter();
    const covers = useOverlayOwnChat() !== undefined;
    if (!isItemTopicPageSlotProps(props)) return null;
    const { subject: topic, lead } = props;
    const page = props.tab.id;
    const open = (): void => {
      if (daemon === undefined || topic === undefined) return;
      if (!covers && lead !== undefined && showTopicHere({ daemon, ferret: lead, topic, page })) return;
      navigate(topicAddress({ daemon, ferret: lead, topic, page }));
    };
    return (
      <div className="fy-topic-part">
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
