import { describe, expect, test } from 'bun:test';
import { channelViewOf } from '@ferretry/plugin-runtimes/contract';
import { opencodeRunnerFor } from '../../daemon/lib/channel.ts';
import { OPENCODE_FACTS } from '../../daemon/lib/home.ts';

const PROTOCOL = OPENCODE_FACTS.protocol;
if (PROTOCOL === undefined) throw new Error('OpenCode declares a protocol');

describe('the runner a channel names', () => {
  test('default and nothing said follow Live replies: ACP while it is on, the pane while it is off', () => {
    expect(opencodeRunnerFor('default', PROTOCOL, true)).toBe('acp');
    expect(opencodeRunnerFor(undefined, PROTOCOL, true)).toBe('acp');
    expect(opencodeRunnerFor('default', PROTOCOL, false)).toBeUndefined();
  });

  test('an explicit protocol is ACP and typed is the pane, Live replies on or off', () => {
    for (const live of [true, false]) {
      expect(opencodeRunnerFor('protocol', PROTOCOL, live)).toBe('acp');
      expect(opencodeRunnerFor('typed', PROTOCOL, live)).toBeUndefined();
    }
  });

  test('the Replies view says what the launch does, for every channel and both Live replies states', () => {
    for (const asked of [undefined, 'default', 'typed', 'protocol'] as const) {
      for (const liveRepliesOn of [true, false]) {
        const view = channelViewOf({
          asked,
          harnessKey: 'opencode',
          displayName: 'OpenCode',
          protocol: PROTOCOL,
          liveRepliesOn,
        });
        expect(view.resolved === 'protocol').toBe(opencodeRunnerFor(asked, PROTOCOL, liveRepliesOn) === 'acp');
        if (view.replies.control === 'choice' && asked === undefined)
          expect(view.replies.defaultsTo).toBe(liveRepliesOn ? 'protocol' : 'typed');
      }
    }
  });
});
