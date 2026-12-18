import { REPLY_DRAFTS_KEY } from '@ferretry/core-ferrets/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { LiveReplyDrafts } from './adapters/live-reply-drafts.ts';

/** Fills `ferrets.reply-drafts` with the policy over a harness draft (`adapters/live-reply-drafts.ts`). */
export default implementDaemon(manifest, {
  build({ kernel }) {
    return {
      hooks: {
        [`ferrets.reply-drafts:${REPLY_DRAFTS_KEY}`]: new LiveReplyDrafts(kernel.redaction, () => kernel.clock.nowMs()),
      },
    };
  },
});
