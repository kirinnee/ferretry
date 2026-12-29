import { expect, test } from 'bun:test';
import type { ClaudeChannel, LedgerRecord } from '../../../contract/index.ts';
import { daemonFlags, senderContext } from '../../../daemon/lib/attempts/sender-context.ts';

const row: LedgerRecord = {
  sendId: 'invented-send',
  acceptedAt: '2026-12-20T00:00:00.000Z',
  acceptedTurn: 0,
  path: 'direct',
  message: 'Invented words.',
  fate: 'accepted',
};

test('a person stays human and typed, including rows without the newer explicit sender field', () => {
  expect(senderContext(row)).toEqual({ sender: 'human', channel: false });
  expect(senderContext({ ...row, senderKind: 'human' })).toEqual({ sender: 'human', channel: false });
});

test('a peer keeps its accepted sender id and resolved name', () => {
  const seen: unknown[] = [];
  const claude: Pick<ClaudeChannel, 'senderName'> = {
    senderName: (speaker, fromName) => {
      seen.push([speaker, fromName]);
      return 'Invented resolved sender';
    },
  };
  expect(senderContext({ ...row, from: 'invented-peer', fromName: 'Invented Peer' }, claude)).toEqual({
    sender: 'agent',
    channel: true,
    from: 'Invented resolved sender',
  });
  expect(seen).toEqual([[{ senderSessionId: 'invented-peer' }, 'Invented Peer']]);
});

test('a guest’s words are typed, never pushed through the channel, which would name them Ferretry’s; sent again they stay a guest’s', () => {
  const by = { kind: 'ferretry' as const, feature: 'Guest', name: 'Anna’s phone' };
  expect(senderContext({ ...row, senderKind: 'daemon', by })).toEqual({ sender: 'daemon', channel: false });
  expect(daemonFlags(by)).toEqual({ guest: true });
  expect(daemonFlags({ kind: 'ferretry', feature: 'Board' })).toEqual({ notice: true });
  expect(daemonFlags(undefined)).toEqual({ notice: true });
});

test('daemon words may use the channel, while Warden words keep their typing hold and stay typed', () => {
  const seen: unknown[] = [];
  const claude: Pick<ClaudeChannel, 'senderName'> = {
    senderName: speaker => {
      seen.push(speaker);
      return 'Ferretry';
    },
  };
  expect(senderContext({ ...row, by: { kind: 'ferretry', feature: 'Board' } }, claude)).toEqual({
    sender: 'daemon',
    channel: true,
    from: 'Ferretry',
  });
  expect(senderContext({ ...row, senderKind: 'daemon', by: { kind: 'ferretry', feature: 'Warden' } }, claude)).toEqual({
    sender: 'daemon',
    channel: false,
    from: 'Ferretry',
  });
  expect(seen).toEqual([{ notice: true }, { notice: true }]);
});
