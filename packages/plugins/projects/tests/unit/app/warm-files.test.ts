import { describe, expect, it } from 'bun:test';
import { warmFileList } from '../../../app/features/file-finder/warm-files.ts';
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
