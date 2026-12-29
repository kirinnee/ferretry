/** A broken `state/ferrets/tags.json` through a REAL daemon: it takes the tags away and nothing else, and is never written over. */
import { afterEach, describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from '../support/real-daemon.ts';

const TAGS = 'state/ferrets/tags.json';

let daemon: RealDaemon | undefined;
afterEach(async () => {
  await daemon?.dispose();
  daemon = undefined;
});

const DAMAGED = {
  'half written': '{"format":1,"ferrets":{"heron":[{"tag":"gar',
  'edited by hand into another shape': '{"format":1,"ferrets":{"heron":["garden"]}}',
};

describe('a tags file that cannot be read', () => {
  test.each(Object.entries(DAMAGED))(
    '%s: every ferret is still there, without tags, and a change is refused',
    async (_name, text) => {
      const running = await bootRealDaemon(
        [
          { id: 'heron', mode: 'interactive' },
          { id: 'wren', mode: 'interactive' },
        ],
        { [TAGS]: text },
      );
      daemon = running;
      const listed = async () => {
        const answer = await running.call('GET', '/v1/ferrets');
        expect([answer.status, answer.text]).toEqual([200, expect.any(String)]);
        const ferrets = JSON.parse(answer.text) as { id: string; tags?: string[] }[];
        return ferrets.map(each => [each.id, each.tags]).sort();
      };
      const bare = [
        ['heron', undefined],
        ['wren', undefined],
      ];

      expect(await listed()).toEqual(bare);
      const change = await running.call('POST', '/v1/ferrets/wren/rename', { tags: { add: ['garden'] } });
      expect([change.status, (JSON.parse(change.text) as { code?: string }).code]).toEqual([503, 'tags_unreadable']);
      // The rest of the same route goes on, and so does the list after the refusal.
      expect((await running.call('POST', '/v1/ferrets/wren/rename', { title: 'Water the beds' })).status).toBe(200);
      expect(await listed()).toEqual(bare);
      expect(await readFile(join(running.home, TAGS), 'utf8')).toBe(text);
    },
  );
});
