/** One page of a topic inside an item of the Agenda (`agenda.item-topic-page`), drawn exactly as the topic's own page draws it. */
import type { PanelProps } from '@ferretry/kernel/manifest';
import { isItemTopicPageSlotProps } from '../../contract/index.ts';
import { TopicTabBody } from '../features/topic-tab-body.tsx';

export function ItemTopicPage(props: PanelProps) {
  return isItemTopicPageSlotProps(props) ? (
    <TopicTabBody docKey={props.docKey} tab={props.tab} tabs={props.tabs} />
  ) : null;
}
