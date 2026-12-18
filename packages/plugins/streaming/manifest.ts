import { REPLY_DRAFTS_KEY, ReplyDraftsHook } from '@ferretry/core-ferrets/contract';
import { definePlugin } from '@ferretry/kernel/manifest';
import { STREAMING } from './contract/index.ts';

/**
 * Live replies (`docs/reply-streaming.md`): a harness that can stream its reply shows it growing in the chat while it is
 * written, and Voice speaks finished lines as they close. It is a plugin so the whole feature can be switched off.
 *
 * It owns the POLICY over a draft, nothing else: it is handed Ferrets' read of the harness draft (`read`, which asks the
 * harness only while a turn works), masks the whole draft with the daemon's redaction before cutting it, holds back a
 * trailing run that could start a secret, applies the whole-draft cap and shares one ask per ferret across readers. It
 * provides `ferrets.reply-drafts`; Ferrets sends `draft` frames only while that hook has a provider. OFF
 * (`config/plugins.yaml`: `streaming: off`, or `fy plugin off streaming`): no provider, so no sampler, no frame and no call
 * to a harness's `replyDraft` (no pane capture): replies appear when the transcript has them, exactly as before.
 * On by default: a plugin is on unless `plugins.yaml` says off.
 */
export default definePlugin({
  id: STREAMING,
  title: 'Live replies',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['view'],
  words: [
    {
      word: 'draft',
      means: 'the reply a ferret is still writing, shown before its message lands',
      insteadOf: ['partial'],
    },
  ],
  hooks: { takes: [{ hook: ReplyDraftsHook, key: REPLY_DRAFTS_KEY }] },
});
