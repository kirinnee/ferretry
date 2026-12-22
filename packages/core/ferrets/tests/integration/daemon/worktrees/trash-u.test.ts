import { afterAll, expect, test } from 'bun:test';
import { answering, saying } from '../../../support/daemon/trash-authorization.ts';
import { cleanupTempDirectories } from '../support/repository.ts';
import { fixture } from '../support/trash-world.ts';

afterAll(cleanupTempDirectories);

const yes = answering(async () => true);

test('probe 1 move: permission revoked during any terminal read leaves the checkout in place', async () => {
  const clean = await fixture();
  const request = await clean.request();
  const before = clean.terminalSamples.length;
  await clean.built.trash!.trash(request, yes);
  const reads = clean.terminalSamples.length - before;
  for (let at = 1; at <= reads; at++) {
    const f = await fixture();
    const wanted = await f.request();
    const start = f.terminalSamples.length;
    let allowed = true;
    f.atTerminalRead(read => {
      if (read - start === at) allowed = false;
    });
    await f.built
      .trash!.trash(
        wanted,
        saying(() => allowed),
      )
      .catch(() => undefined);
    if (!allowed) expect([at, await f.io.fileSystem.type(f.target)]).toEqual([at, 'directory']);
  }
}, 120_000);
