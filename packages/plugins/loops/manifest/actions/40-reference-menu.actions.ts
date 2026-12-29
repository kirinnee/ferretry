/** The composer's `~` menu: the machine's loops (reference.catalog). Conversation is an optional use, so with it off nothing asks. */
import { manifestFragment } from '@ferretry/kernel/manifest';
import { ReferenceCatalog } from '@ferretry/plugin-conversation/contract';

export default manifestFragment({
  hooks: {
    takes: [{ hook: ReferenceCatalog, key: '~' }],
  },
});
