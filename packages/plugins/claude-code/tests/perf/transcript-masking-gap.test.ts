/**
 * CORE-4c-3 (perf tier): the Claude Code transcript window (cap MAX_TRANSCRIPT_BYTES 8 MiB, transcript.ts) is masked
 * without holding the main thread over 60 ms. The stand-in scope holds the thread as the Vault's sync `text` does
 * (1 ms per 8 KiB) and pays the same in 64 KiB slices through `textAsync`; see `../support/masking-stand-in.ts`.
 */
import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FerretId } from '@ferretry/kernel/contract';
import { nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import { HOME_FILES } from '../../daemon/lib/harness/launch.ts';
import { transcriptPart } from '../../daemon/harness/parts/transcript.ts';
import { describeGaps, gapsOfRepeated, holdProblems } from '@ferretry/std/testing/gaps';
import { SECRET, standIn } from '../support/masking-stand-in.ts';

const folders: string[] = [];
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

test('a transcript window with one 7 MiB text: p90 gap under 60 ms, and the sync text is never asked for it', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'claude-transcript-gap-'));
  folders.push(parent);
  const home = join(parent, 'fy-home');
  const agent = join(home, 'state', 'claude-code', 'agent-homes', 'f1');
  await mkdir(join(agent, 'projects', '-work'), { recursive: true });
  const roots = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home, plugin: 'claude-code', worktrees: join(parent, 'worktrees') },
    ['agent-homes', 'harness-history'],
    () => undefined,
  );
  await writeFile(join(agent, HOME_FILES.conversation), JSON.stringify({ format: 1, id: 'conv-1', cwd: '/work' }));
  const when = '2026-11-01T10:00:00.000Z';
  await writeFile(
    join(agent, 'projects', '-work', 'conv-1.jsonl'),
    JSON.stringify({
      type: 'user',
      uuid: 'u1',
      timestamp: when,
      message: { content: `my ${SECRET} here ${'y'.repeat(7 * 1024 * 1024)}` },
    }),
  );
  const gauge = { big: 0, sliced: 0 };
  const part = transcriptPart({
    deps: { roots, redaction: standIn(gauge, true), clock: { nowMs: () => 1 } },
    delivered: new Set<string>(),
    imported: new Map(),
  } as never);
  await part.transcript.read('f1' as FerretId); // warm

  const { gaps } = await gapsOfRepeated(async () => await part.transcript.read('f1' as FerretId));

  console.log(`claude-code transcript 7 MiB text: ${describeGaps(gaps, 60)}`);
  expect(gauge.big).toBe(0);
  expect(holdProblems(gaps, 60)).toEqual([]);
}, 60_000);
