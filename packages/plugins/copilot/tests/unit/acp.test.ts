import { describe, expect, test } from 'bun:test';
import { channelViewOf } from '@ferretry/plugin-runtimes/contract';
import { acpArguments, COPILOT_ACP_NAMES, COPILOT_PROTOCOL, copilotRunnerFor } from '../../daemon/lib/acp.ts';
import { COPILOT_HOME_ENV } from '../../daemon/lib/environment.ts';
import { COPILOT_FACTS } from '../../daemon/lib/home.ts';

describe('the ACP argv', () => {
  test('golden: the flag, the fixed safety flags, and nothing that names a session or a listener', () => {
    expect(acpArguments({ permissionMode: 'auto' })).toEqual([
      '--acp',
      '--no-auto-update',
      '--secret-env-vars=COPILOT_GITHUB_TOKEN',
      '--no-ask-user',
    ]);
  });

  test('skip adds --yolo, and a model and an effort follow as the pane takes them', () => {
    expect(acpArguments({ permissionMode: 'skip', model: 'gpt-6', effort: 'high' })).toEqual([
      '--acp',
      '--no-auto-update',
      '--secret-env-vars=COPILOT_GITHUB_TOKEN',
      '--no-ask-user',
      '--yolo',
      '--model',
      'gpt-6',
      '--effort',
      'high',
    ]);
  });

  test('the names the ACP command may set are exactly the private-home variables', () => {
    expect(COPILOT_ACP_NAMES).toEqual(Object.keys(COPILOT_HOME_ENV));
  });
});

describe('what Copilot declares about its protocol', () => {
  test('ACP, measured to stream, with the pane as its normal route to fall back to, and the evidence line', () => {
    expect(COPILOT_PROTOCOL).toEqual({
      kind: 'acp',
      streams: true,
      typedRoute: true,
      evidence: 'GitHub Copilot CLI 1.0.121 --acp: 575 chunks over 14.8 s, first 0.06 s (fake BYOK endpoint)',
    });
    expect(COPILOT_FACTS.protocol).toBe(COPILOT_PROTOCOL);
  });
});

describe('the runner a channel names', () => {
  test('an explicit protocol is the ACP runner, Live replies on or off; typed is always the pane', () => {
    for (const live of [true, false]) {
      expect(copilotRunnerFor('protocol', live)).toBe('acp');
      expect(copilotRunnerFor('typed', live)).toBeUndefined();
    }
  });

  test('default and nothing said follow Live replies: ACP while it is on, the pane while it is off', () => {
    expect(copilotRunnerFor('default', true)).toBe('acp');
    expect(copilotRunnerFor(undefined, true)).toBe('acp');
    expect(copilotRunnerFor('default', false)).toBeUndefined();
    expect(copilotRunnerFor(undefined, false)).toBeUndefined();
  });
});

describe('the Replies view says what the launch does', () => {
  test('for every channel and both Live replies states, the view resolves to the runner copilotRunnerFor names', () => {
    for (const asked of [undefined, 'default', 'typed', 'protocol'] as const) {
      for (const liveRepliesOn of [true, false]) {
        const view = channelViewOf({
          asked,
          harnessKey: 'copilot',
          displayName: 'GitHub Copilot',
          protocol: COPILOT_PROTOCOL,
          liveRepliesOn,
        });
        expect(view.resolved === 'protocol').toBe(copilotRunnerFor(asked, liveRepliesOn) === 'acp');
      }
    }
  });
});
