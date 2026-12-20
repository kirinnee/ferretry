import { defineConfig, neverLoosens } from '@ferretry/kernel/contract';
import { z } from 'zod';

/** New local sends can return to the ordinary Mailbox path without restarting any ferret. */
export const MailboxConfigFile = defineConfig({
  file: 'mailbox.yaml',
  schema: z.strictObject({ sendThroughTail: z.boolean().default(true) }).default({ sendThroughTail: true }),
  axis: 'configure',
  loosens: neverLoosens,
});
