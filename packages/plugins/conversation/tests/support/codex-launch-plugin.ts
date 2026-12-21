import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { CODEX_LAUNCH_RECORD_KEY, LaunchRecords, type LaunchRecord } from '../../contract/index.ts';

/**
 * A stand-in for the Codex plugin's end of `conversation.launch-record`: a plugin with Codex's real manifest id that takes
 * the hook under its one key and answers the record the test gives it, the way the real plugin's `recordedLaunch` does.
 * The id is written out here, not read from the constant under test.
 */
export const codexLaunchStandIn = (recordedLaunch: () => Promise<object | undefined>) =>
  implementDaemon(
    definePlugin({
      id: 'codex',
      title: 'Codex (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: LaunchRecords, key: CODEX_LAUNCH_RECORD_KEY }] },
    }),
    {
      build: () => ({
        hooks: {
          [`${LaunchRecords.name}:${CODEX_LAUNCH_RECORD_KEY}`]: {
            recordedLaunch: recordedLaunch as () => Promise<LaunchRecord | undefined>,
          },
        },
      }),
    },
  );
