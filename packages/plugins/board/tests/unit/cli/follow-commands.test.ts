import { describe, expect, it } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { FollowCommands } from '../../../cli/lib/follow-commands.ts';
import { CapturingOutput } from './related-fixtures.ts';

const PR = 'https://github.com/pebble/garden/pull/7';
const AT = '2026-10-30T12:00:00.000Z';

const rig = (follows: readonly object[] = [{ url: PR, on: ['merged', 'review'], at: AT }]) => {
  const calls: unknown[] = [];
  const output = new CapturingOutput();
  const client = {
    call: async (route: string, options: { body?: unknown }) => {
      calls.push([route, options.body]);
      return { follows };
    },
  } as unknown as PluginClient;
  return { calls, output, commands: new FollowCommands(client, output) };
};

describe('fy notice follow', () => {
  it('should follow, follow no more, and say what is followed', async () => {
    const { calls, output, commands } = rig();
    await commands.follow(PR, 'merged, review', false);
    await commands.follow(PR, undefined, true);
    await commands.follow('', undefined, false);
    await commands.unfollow(PR, false);
    expect(calls).toEqual([
      ['POST /v1/board/follows', { url: PR, on: ['merged', 'review'] }],
      ['POST /v1/board/follows', { url: PR }],
      ['GET /v1/board/follows', undefined],
      ['POST /v1/board/follows/end', { url: PR }],
    ]);
    expect(output.lines[0]).toBe(`You follow:\n- ${PR} (merged, review)`);
    expect(JSON.parse(output.lines[1] ?? '')).toEqual({ follows: [{ url: PR, on: ['merged', 'review'], at: AT }] });
    const none = rig([]);
    await none.commands.follow('', undefined, false);
    expect(none.output.lines).toEqual(['You follow no pull request.']);
  });

  it('should refuse an event it does not know, none at all, and what is no pull request', async () => {
    const { calls, commands } = rig();
    expect(commands.follow(PR, 'merged,push', false)).rejects.toThrow(
      '--on takes merged, closed, checks, review, comment',
    );
    expect(commands.follow(PR, ' , ', false)).rejects.toThrow('--on takes');
    expect(commands.follow('pebble/garden#7', undefined, false)).rejects.toThrow('by its address');
    expect(commands.unfollow('7', false)).rejects.toThrow('by its address');
    expect(calls).toEqual([]);
  });
});
