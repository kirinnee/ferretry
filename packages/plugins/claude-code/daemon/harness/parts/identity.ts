import { CLAUDE_CODE_FACTS } from '../../lib/harness/facts.ts';
import { SEND_NOW_CHORD } from '../../lib/harness/send-now.ts';
import type { ClaudeCore, Serves } from './core.ts';

export const identityPart = (_core: ClaudeCore): Serves<'accepts' | 'facts' | 'key' | 'sendNow' | 'turnStop'> => ({
  key: 'claude-code' as const,
  facts: CLAUDE_CODE_FACTS,
  /** Claude spends an Anthropic sign-in, an API key, or a proxy or endpoint that speaks the Anthropic API. */
  accepts: ['anthropic', 'api-key', 'proxy', 'endpoint'] as const,
  /**
   * Today's stop key, harmless at an idle prompt (today's `STOP_KEY_SAFE_WHEN_IDLE`): at an interactive pane it clears a
   * half-typed composer or closes a menu, which is what "stop" means to the person pressing it.
   */
  turnStop: { key: 'Escape', safeWhenIdle: true } as const,
  /** A message to a busy pane is sent with `C-x C-s` (`chat:sendNow`): see `send-now.ts`. Pinned in the ferret's home at launch. */
  sendNow: SEND_NOW_CHORD,
});
