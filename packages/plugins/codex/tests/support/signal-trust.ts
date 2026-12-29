import { CODEX_SIGNAL_HOOKS } from '../../daemon/lib/signal-hook.ts';

/** Codex's spelling of the four events in a trust entry, stated here a second time on purpose. */
const LABELS = {
  Stop: 'stop',
  PermissionRequest: 'permission_request',
  PreCompact: 'pre_compact',
  PostCompact: 'post_compact',
  UserPromptSubmit: 'user_prompt_submit',
  PreToolUse: 'pre_tool_use',
} as const;
type Event = keyof typeof LABELS;

/** Codex's hash of one command hook without a matcher (config/src/fingerprint.rs), written out apart from the code under test. */
export const codexHash = (event: Event, command: string): string =>
  `sha256:${new Bun.CryptoHasher('sha256')
    .update(
      `{"event_name":"${LABELS[event]}","hooks":[{"async":false,"command":${JSON.stringify(command)},"timeout":600,"type":"command"}]${event === 'PreToolUse' ? ',"matcher":"Bash"' : ''}}`,
    )
    .digest('hex')}`;

/** The only trust entries a launch may carry: ours, each after `before` groups of the person's on that event. */
export const ourTrust = (before: Partial<Record<Event, number>> = {}) =>
  Object.fromEntries(
    (Object.keys(LABELS) as Event[]).map(event => [
      `/<session-flags>/config.toml:${LABELS[event]}:${String(before[event] ?? 0)}:0`,
      { trusted_hash: codexHash(event, CODEX_SIGNAL_HOOKS[event][0].hooks[0].command) },
    ]),
  );

/** The whole `hooks` table a launch carries when the person's launch flags name no hook. */
export const OUR_HOOKS = { ...CODEX_SIGNAL_HOOKS, state: ourTrust() };
