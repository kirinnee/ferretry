/**
 * The one place a runtime's `channel` is decided (contract/channel.ts): the table row by row, the plain line a harness with
 * nothing to switch shows, and the view the Replies control reads. Owner order: only a measured streaming protocol is ever
 * offered, and it can always be turned off.
 */
import { describe, expect, test } from 'bun:test';
import type { HarnessProtocolFact } from '@ferretry/core-ferrets/contract';
import { channelViewOf, noSwitchLine, resolveChannel } from '../../contract/channel.ts';

const CODEX: HarnessProtocolFact = { kind: 'app-server', streams: true, typedRoute: true, evidence: 'measured' };
const ACP_STREAMS: HarnessProtocolFact = { kind: 'acp', streams: true, typedRoute: false, evidence: 'measured' };
const ACP_COARSE: HarnessProtocolFact = { kind: 'acp', streams: false, typedRoute: false, evidence: 'measured' };
const NO_STREAM_WITH_PANE: HarnessProtocolFact = {
  kind: 'acp',
  streams: false,
  typedRoute: true,
  evidence: 'measured',
};

describe('resolveChannel', () => {
  test('a harness that resumes Normal says so only when its new conversations are Live', () => {
    const protocol = { ...CODEX, resumesTyped: true };
    for (const asked of [undefined, 'protocol', 'typed'] as const) {
      for (const liveRepliesOn of [false, true]) {
        const view = channelViewOf({ asked, protocol, liveRepliesOn, harnessKey: 'codex', displayName: 'Codex' });
        expect(view.why).toBe(
          view.resolved === 'protocol' ? 'Live for new conversations; a resumed conversation runs Normal.' : undefined,
        );
      }
    }
  });
  test('an offered protocol can keep the normal route as default until consumers are wired', () => {
    const protocol = { ...CODEX, defaultChannel: 'typed' as const };
    for (const asked of [undefined, 'default'] as const) {
      for (const liveRepliesOn of [false, true]) {
        expect(resolveChannel(asked, protocol, liveRepliesOn)).toEqual({ channel: 'typed' });
        expect(
          channelViewOf({ asked, protocol, liveRepliesOn, harnessKey: 'codex', displayName: 'Codex' }).replies,
        ).toEqual({ control: 'choice', protocol: 'app-server', defaultsTo: 'typed', liveRepliesOn });
      }
    }
    expect(resolveChannel('protocol', protocol, false)).toEqual({ channel: 'protocol' });
  });
  test('typed is always typed where the harness has a normal route', () => {
    expect(resolveChannel('typed', CODEX, true)).toEqual({ channel: 'typed' });
    expect(resolveChannel('typed', CODEX, false)).toEqual({ channel: 'typed' });
    expect(resolveChannel('typed', undefined, true)).toEqual({ channel: 'typed' });
  });

  test('default follows Live replies for a streaming protocol with a normal route', () => {
    expect(resolveChannel('default', CODEX, true)).toEqual({ channel: 'protocol' });
    expect(resolveChannel(undefined, CODEX, true)).toEqual({ channel: 'protocol' });
    expect(resolveChannel('default', CODEX, false)).toEqual({ channel: 'typed' });
  });

  test('a protocol that defaults typed is offered but only an explicit protocol runs it, Live replies on or off', () => {
    const OFFERED: HarnessProtocolFact = { ...CODEX, defaultsTyped: true };
    for (const live of [true, false]) {
      expect(resolveChannel('default', OFFERED, live)).toEqual({ channel: 'typed' });
      expect(resolveChannel(undefined, OFFERED, live)).toEqual({ channel: 'typed' });
      expect(resolveChannel('typed', OFFERED, live)).toEqual({ channel: 'typed' });
      expect(resolveChannel('protocol', OFFERED, live)).toEqual({ channel: 'protocol' });
    }
    const view = channelViewOf({
      asked: undefined,
      harnessKey: 'copilot',
      displayName: 'GitHub Copilot',
      protocol: OFFERED,
      liveRepliesOn: true,
    });
    expect(view).toMatchObject({
      asked: 'default',
      resolved: 'typed',
      replies: { control: 'choice', protocol: 'app-server', defaultsTo: 'typed', liveRepliesOn: true },
    });
  });

  test('an explicit protocol beats the Live replies switch', () => {
    expect(resolveChannel('protocol', CODEX, false)).toEqual({ channel: 'protocol' });
    expect(resolveChannel('protocol', CODEX, true)).toEqual({ channel: 'protocol' });
  });

  test('a harness with no protocol, or one that does not stream, is typed and says why when protocol was asked', () => {
    expect(resolveChannel('default', undefined, true)).toEqual({ channel: 'typed' });
    expect(resolveChannel('default', NO_STREAM_WITH_PANE, true)).toEqual({ channel: 'typed' });
    expect(resolveChannel('protocol', undefined, true, 'Kiro')).toEqual({
      channel: 'typed',
      why: "Kiro's protocol does not stream, so it runs normally.",
    });
    expect(resolveChannel('protocol', NO_STREAM_WITH_PANE, true).why).toBe(
      "This harness's protocol does not stream, so it runs normally.",
    );
  });

  test('a harness whose protocol is its only route is never typed, streaming or not', () => {
    for (const protocol of [ACP_STREAMS, ACP_COARSE]) {
      expect(resolveChannel('default', protocol, false)).toEqual({ channel: 'protocol' });
      expect(resolveChannel('protocol', protocol, true)).toEqual({ channel: 'protocol' });
      expect(resolveChannel('typed', protocol, true, 'dsh')).toEqual({
        channel: 'protocol',
        why: 'dsh has no normal route, so it runs on its protocol.',
      });
    }
  });
});

describe('noSwitchLine', () => {
  test('says the protocol is the only route, and whether it streams', () => {
    expect(noSwitchLine('ferretry-free', 'Ferretry Free', ACP_STREAMS)).toBe(
      'Replies always stream live for this harness.',
    );
    expect(noSwitchLine('dsh', 'DeepSeek dsh', ACP_COARSE)).toBe('dsh sends its reply when it is finished.');
  });

  test('says where Claude Code’s live text comes from, and that nothing else can stream', () => {
    expect(noSwitchLine('claude-code', 'Claude Code', undefined)).toBe(
      'Claude Code shows live text from its screen; there is no protocol to switch.',
    );
    expect(noSwitchLine('kiro', 'Kiro', undefined)).toBe(
      'Kiro has no live route in Ferretry yet, so it runs normally.',
    );
    expect(noSwitchLine('kiro', 'Kiro', NO_STREAM_WITH_PANE)).toBe(
      'Kiro has no live route in Ferretry yet, so it runs normally.',
    );
  });
});

describe('channelViewOf', () => {
  const view = (input: Partial<Parameters<typeof channelViewOf>[0]>) =>
    channelViewOf({
      asked: undefined,
      harnessKey: 'codex',
      displayName: 'Codex',
      protocol: CODEX,
      liveRepliesOn: true,
      ...input,
    });

  test('offers the choice for a measured streaming protocol with a normal route, and says what default means now', () => {
    expect(view({})).toEqual({
      asked: 'default',
      resolved: 'protocol',
      replies: { control: 'choice', protocol: 'app-server', defaultsTo: 'protocol', liveRepliesOn: true },
    });
    expect(view({ asked: 'typed', liveRepliesOn: false })).toEqual({
      asked: 'typed',
      resolved: 'typed',
      replies: { control: 'choice', protocol: 'app-server', defaultsTo: 'typed', liveRepliesOn: false },
    });
  });

  test('gives every other harness one plain line and never a choice', () => {
    expect(view({ harnessKey: 'claude-code', displayName: 'Claude Code', protocol: undefined }).replies).toEqual({
      control: 'line',
      line: 'Claude Code shows live text from its screen; there is no protocol to switch.',
    });
    expect(view({ protocol: ACP_COARSE, harnessKey: 'dsh', displayName: 'DeepSeek dsh' }).replies).toEqual({
      control: 'line',
      line: 'dsh sends its reply when it is finished.',
    });
  });

  test('says Live is the default only when the workspace is trusted for a harness that gates it (Kiro), and nothing for the rest', () => {
    const KIRO: HarnessProtocolFact = { ...CODEX, kind: 'acp' };
    const kiro = view({ harnessKey: 'kiro', displayName: 'Kiro', protocol: KIRO });
    // The launch still resolves `default` to the protocol (Kiro's own guard applies the trust gate after it); only the words are conditional.
    expect(kiro.resolved).toBe('protocol');
    expect(kiro.replies).toEqual({
      control: 'choice',
      protocol: 'acp',
      defaultsTo: 'protocol',
      liveRepliesOn: true,
      defaultCondition:
        'Kiro starts Live by default only when its workspace is trusted (trustWorkspace); otherwise it stays Normal.',
      newAgentsOnly: true,
    });
    // Nothing to qualify when the default is Normal anyway, or when the harness has no such gate.
    expect(view({ harnessKey: 'kiro', displayName: 'Kiro', protocol: KIRO, liveRepliesOn: false }).replies).toEqual({
      control: 'choice',
      protocol: 'acp',
      defaultsTo: 'typed',
      liveRepliesOn: false,
      newAgentsOnly: true,
    });
    expect(view({ harnessKey: 'opencode', displayName: 'OpenCode', protocol: KIRO }).replies).toEqual({
      control: 'choice',
      protocol: 'acp',
      defaultsTo: 'protocol',
      liveRepliesOn: true,
      newAgentsOnly: true,
    });
    // Codex fixes nothing at creation: its launch follows the channel at every start, so it carries none of these words.
    expect(view({ harnessKey: 'codex', displayName: 'Codex', protocol: KIRO }).replies).toEqual({
      control: 'choice',
      protocol: 'acp',
      defaultsTo: 'protocol',
      liveRepliesOn: true,
    });
  });

  test('carries the sentence when the asked channel is not the one used', () => {
    const answer = view({ asked: 'protocol', protocol: undefined, displayName: 'Kiro', harnessKey: 'kiro' });
    expect(answer.resolved).toBe('typed');
    expect(answer.why).toBe("Kiro's protocol does not stream, so it runs normally.");
  });
});
