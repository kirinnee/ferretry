/**
 * Whether a PERSON answered the Warden's first-run page: the machine's one small record (`state/warden/setup-answer.json`).
 * `warden.yaml` cannot say it, because the setup's own default writes that file too. No record is `none`, whatever the file says
 * (every older machine, every default-written file); `declined` is the person's No to the one quiet offer.
 */

import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  type WardenSetupAnswer,
  type WardenSetupAnswerView,
  WardenSetupAnswerViewSchema,
} from '../../contract/setup-answer.ts';

export type SetupAnswerRead = WardenSetupAnswerView['answer'];

/** The record, or `none` when it cannot be read: an offer that is not sure it was answered is not shown (never a loop of offers). */
export const readSetupAnswer = async (client: Pick<PluginClient, 'call'>): Promise<SetupAnswerRead | 'unreadable'> => {
  try {
    return WardenSetupAnswerViewSchema.parse(await client.call<unknown>('GET /v1/warden/setup-answer', { quiet: true }))
      .answer;
  } catch {
    return 'unreadable';
  }
};

/** Writes the person's answer. Said by the person's own press, so a step-up the machine wants may be asked for. */
export const writeSetupAnswer = async (
  client: Pick<PluginClient, 'call'>,
  answer: WardenSetupAnswer,
): Promise<void> => {
  await client.call<unknown>('PUT /v1/warden/setup-answer', { body: { answer } });
};
