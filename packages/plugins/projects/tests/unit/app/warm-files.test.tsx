import { describe, expect, it } from 'bun:test';
import { mount } from '@ferretry/app/testing';
import { useWarmFileList, warmFileList } from '../../../app/features/file-finder/warm-files.ts';
import { type Call, scripted } from './support/client.ts';

const FILES = 'GET /v1/projects/:id/files';

describe('warmFileList', () => {
  it('sends one small read per project and daemon, and a failed one may be tried again', async () => {
    const calls: Call[] = [];
    let failing = true;
    const client = scripted(
      {
        [FILES]: () => {
          if (failing) throw new Error('away');
          return { files: [], total: 0, index: {} };
        },
      },
      calls,
    );
    expect(warmFileList(client, 'p1')).toBe(true);
    expect(warmFileList(client, 'p1')).toBe(false);
    expect(warmFileList(client, 'p2')).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(calls.map(call => [call.params, call.query])).toEqual([
      [{ id: 'p1' }, { limit: '1' }],
      [{ id: 'p2' }, { limit: '1' }],
    ]);
    // Nobody pressed for this read: it is quiet, so a locked computer never asks for the passkey because of it.
    expect(calls.every(call => call.quiet === true)).toBe(true);
    // the failure forgot p1: the next opening tries again
    failing = false;
    expect(warmFileList(client, 'p1')).toBe(true);
  });
});

function Warm({ client, hold, holdMs }: { client: ReturnType<typeof scripted>; hold: boolean; holdMs: number }) {
  useWarmFileList(client, 'held', true, hold, holdMs);
  return null;
}

describe('useWarmFileList', () => {
  it('starts at once when nothing is in front of it, and only after the hold when the worktree reads are', async () => {
    const calls: Call[] = [];
    const client = scripted({ [FILES]: () => ({ files: [], total: 0, index: {} }) }, calls);
    const held = await mount(<Warm client={client} hold={true} holdMs={40} />);
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(calls).toHaveLength(0);
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(calls).toHaveLength(1);
    await held.unmount();
    const free = scripted({ [FILES]: () => ({ files: [], total: 0, index: {} }) }, calls);
    const now = await mount(<Warm client={free} hold={false} holdMs={40} />);
    expect(calls).toHaveLength(2);
    await now.unmount();
  });
});
