import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { InputRequestFiles } from '../../../../contract/index.ts';

/**
 * The real bytes the release that had format 1 wrote (`tests/fixtures/upgrade/input-requests.v1.json`), opened through the
 * state port: the identity step of `input-requests.upgrade.ts` takes them to format 2 with nothing lost.
 */
const REQUEST = 'a'.repeat(32);
const FIXTURE = join(import.meta.dir, '..', '..', '..', 'fixtures', 'upgrade', 'input-requests.v1.json');

test('input-requests.v1.json opens as a format 2 request with everything it held', async () => {
  const folder = new MemoryStateFolder();
  folder.plant(InputRequestFiles, readFileSync(FIXTURE, 'utf8'), REQUEST);
  const read = await folder.port([InputRequestFiles]).read(InputRequestFiles, REQUEST);

  expect(read.ok).toBe(true);
  if (!read.ok) return;
  expect(read.value).toMatchObject({
    format: 2,
    id: REQUEST,
    ferret: 'f1',
    state: 'pending',
    raise: { target: { kind: 'terminal', key: 'dev' }, prompt: 'Password:', submit: 'offer-owner' },
  });
});
