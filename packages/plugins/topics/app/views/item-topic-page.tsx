/**
 * One page of a topic inside an item of the Agenda (`agenda.item-topic-page`), drawn exactly as the topic's own page draws it, and under it
 * the way to the whole topic. An item covers the chat, so from there the press goes to the chat with the topic open beside it, and Back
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
    const open = (): void => {
      if (daemon === undefined || topic === undefined) return;
      if (!covers && lead !== undefined && showTopicHere({ daemon, ferret: lead, topic })) return;
      navigate(topicAddress({ daemon, ferret: lead, topic }));
    };
    return (
      <>
        <TopicTabBody docKey={props.docKey} tab={props.tab} tabs={props.tabs} />
        {daemon === undefined || topic === undefined ? null : (
          <Button
            className="kt-btn--flush-start fy-topic__open"
            data-open-topic={topic}
            onClick={open}
            type="button"
            variant="quiet"
          >
            <TopicMark /> Open topic
          </Button>
        )}
      </>
    );
  };
}
