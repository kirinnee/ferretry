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
      '--secret-env-vars=COPILOT_GITHUB_TOKEN,COPILOT_PROVIDER_API_KEY',
      '--no-ask-user',
    ]);
  });

  test('skip adds --yolo, and a model and an effort follow as the pane takes them', () => {
    expect(acpArguments({ permissionMode: 'skip', model: 'gpt-6', effort: 'high' })).toEqual([
      '--acp',
      '--no-auto-update',
      '--secret-env-vars=COPILOT_GITHUB_TOKEN,COPILOT_PROVIDER_API_KEY',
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
      defaultsTyped: true,
      evidence: 'GitHub Copilot CLI 1.0.121 --acp: 575 chunks over 14.8 s, first 0.06 s (fake BYOK endpoint)',
    });
    expect(COPILOT_FACTS.protocol).toBe(COPILOT_PROTOCOL);
  });
});

describe('the runner a channel names', () => {
  test('only an explicit protocol is the ACP runner, Live replies on or off; typed, default and nothing said are the pane', () => {
    for (const live of [true, false]) {
      expect(copilotRunnerFor('protocol', live)).toBe('acp');
      expect(copilotRunnerFor('typed', live)).toBeUndefined();
      expect(copilotRunnerFor('default', live)).toBeUndefined();
      expect(copilotRunnerFor(undefined, live)).toBeUndefined();
    }
  });
});

describe("the Replies view says what the launch does (A703: the default stays Normal, which keeps Copilot's folder approval)", () => {
  const view = (asked: 'default' | 'typed' | 'protocol' | undefined, liveRepliesOn = true) =>
    channelViewOf({
      asked,
      harnessKey: 'copilot',
      displayName: 'GitHub Copilot',
      protocol: COPILOT_PROTOCOL,
      liveRepliesOn,
    });

  test('unset or default is Normal on the launch AND in the view, Live replies on or off', () => {
    for (const liveRepliesOn of [true, false])
      for (const asked of [undefined, 'default'] as const) {
        expect(copilotRunnerFor(asked, liveRepliesOn)).toBeUndefined();
        const answer = view(asked, liveRepliesOn);
        expect(answer.resolved).toBe('typed');
        expect(answer.replies).toMatchObject({ control: 'choice', defaultsTo: 'typed' });
      }
  });

  test('an explicit Live is the protocol on the launch and in the view; typed stays the pane', () => {
    expect(copilotRunnerFor('protocol', true)).toBe('acp');
    expect(view('protocol').resolved).toBe('protocol');
    expect(view('typed').resolved).toBe('typed');
  });

  test('the two routes say what each does about the folder approval, and that a change reaches new agents only', () => {
    expect(view(undefined).replies).toMatchObject({
      choiceNotes: {
        protocol: "No folder approval prompt: Copilot's native one is skipped.",
        typed: "Keeps Copilot's native folder approval.",
      },
      newAgentsOnly: true,
    });
  });
});
