/**
 * THE FIELDS OF AN OLDER FORM (raised with the flags `fy agenda add` had before): the whole ask (`GET /v1/agenda/asks/:ask`) carries none, so the
 * page reads them from the ferret's own agenda item, the read the chat's form already uses. Nothing here is a new route or schema.
 */

import { AgendaFormFieldSchema } from '@ferretry/core-asks/contract/v2';
import { type AgendaCall, agendaCall } from './agenda-call.ts';
import type { FormField } from './form-values.ts';

const ITEM = 'GET /v1/ferrets/:ferretId/agenda/:id';

/** The fields of one form ask at EXACTLY this version, as the ferret holds them; rejects when there are none, one does not parse or the version moved. */
export async function readOlderFormFields(
  client: AgendaCall,
  ferretId: string,
  id: string,
  version: number,
): Promise<readonly FormField[]> {
  const body = await agendaCall(client, ITEM, { params: { ferretId, id } });
  const item = body as { readonly fields?: unknown; readonly askVersion?: unknown } | null;
  // The ferret's item says its version only above 1: a rewrite between the whole ask and this read must never pair new questions with an old ask.
  if ((typeof item?.askVersion === 'number' ? item.askVersion : 1) !== version)
    throw new Error('The questions changed while they were read.');
  const fields = item?.fields;
  return AgendaFormFieldSchema.array().min(1).parse(fields) as readonly FormField[];
}
