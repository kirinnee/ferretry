/** One topic, read for its page (Work E16): the topic and its items in one request, kept true by `asks.v2.changed` (`useLiveRead`). */

import { useLiveRead } from '@ferretry/app';
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { readTopic } from '../../contract/index.ts';
import type { TopicClient } from '../lib/topic-runtime.ts';

export const useTopic = (client: TopicClient, id: string) => useLiveRead(client, id, readTopic, AsksChangedV2);
