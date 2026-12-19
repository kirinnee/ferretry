/** The ask a link names: `?ask=A3` on the address (where a notification tap lands), or `null` for none or a malformed id. */

import { AskIdSchema } from '@ferretry/core-asks/contract/v2';

const ASK_PARAMETER = 'ask';

export const askFromSearch = (search: string): string | null => {
  const raw = new URLSearchParams(search).get(ASK_PARAMETER);
  const parsed = raw === null ? undefined : AskIdSchema.safeParse(raw);
  return parsed?.success === true ? parsed.data : null;
};
