import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  type ControlBodySchema,
  type PhoneHolder,
  type PhoneView,
  PhoneViewSchema,
  PhonesAnswerSchema,
} from '../../contract/index.ts';
import { z } from 'zod';

const ACTS = {
  list: 'GET /v1/devices',
  open: 'POST /v1/devices/:worker/:phone/open',
  close: 'POST /v1/devices/:worker/:phone/close',
  control: 'POST /v1/devices/:worker/:phone/control',
} as const;

/** The two parts of a phone's address; both are the worker's own handles. */
export interface PhoneAddress {
  readonly worker: string;
  readonly id: string;
}
const params = (phone: PhoneAddress) => ({ worker: phone.worker, phone: phone.id });

/** The phones the linked workers list. Parsed at the boundary: an answer that is not a phone list is an error, never a guess. `quiet`: nobody asked for it, so a passkey is not asked for either. */
export async function listPhones(client: PluginClient, quiet = true): Promise<readonly PhoneView[]> {
  return PhonesAnswerSchema.parse(await client.call(ACTS.list, { quiet })).phones;
}

export async function openPhone(client: PluginClient, phone: PhoneAddress): Promise<PhoneView> {
  return PhoneViewSchema.parse(await client.call(ACTS.open, { params: params(phone) }));
}

export async function closePhone(client: PluginClient, phone: PhoneAddress): Promise<void> {
  await client.call(ACTS.close, { params: params(phone) });
}

/** Take the phone over, or hand it back: answers who holds it now. */
export async function setHolder(
  client: PluginClient,
  phone: PhoneAddress,
  act: z.infer<typeof ControlBodySchema>['act'],
): Promise<PhoneHolder> {
  const answer = z
    .strictObject({ holder: z.enum(['free', 'person']) })
    .parse(await client.call(ACTS.control, { params: params(phone), body: { act } }));
  return answer.holder;
}
