/**
 * A ferret leaves the ACP route while its agent still has the final reply in the write queue: the Tail's switch waits for the
 * runner to say the file is written, reads it to its end, and only then moves on. With the real runner, the real supervisor and
 * the real Tail host.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import type { TailRecord } from '@ferretry/core-ferrets/contract';
import { createTailProcess } from '../../../../core/ferrets/tail/lib/process.ts';
import { type RosterItem, createTailSupervisor } from '../../../../core/ferrets/tail/lib/supervisor.ts';
import { literalMasker } from '../../../../core/ferrets/tests/unit/daemon/tail/masking.ts';
import { sqliteDouble } from '../../../../core/ferrets/tests/unit/daemon/tail-log/support.ts';
import { memoryFiles } from '../../../../core/ferrets/tests/unit/tail/support.ts';
import { ACP_RECORDS, ACP_TRANSCRIPTS, acpTailFile } from '../../contract/index.ts';
import { acpTailImplementation, ferretryAcpTailImplementation } from '../../tail/index.ts';
import { FERRET, until, type World, world } from '../support/world.ts';

const worlds: World[] = [];
afterEach(async () => {
  for (const made of worlds.splice(0)) await made.done();
});

const OTHER = '/h/state/acp/transcripts/other.jsonl';

describe('a route switch while the last reply is still being written', () => {
  test('the late final reply is a row, never lost to the switch', async () => {
    const w = await world();
    worlds.push(w);
    // A disk that is slow: every append lands 80 ms after it was asked.
    const append = w.state.append.bind(w.state);
    (w.state as { append: unknown }).append = async (...args: Parameters<typeof append>) => {
      await new Promise(resolve => setTimeout(resolve, 80));
      return await append(...args);
    };
    const started = await w.runner.start(
      await w.spec({
        prompts: [
          [
            { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'last words' } } },
            { crash: 3 },
          ],
        ],
      }),
    );
    if (!started.ok) throw new Error(w.logLines());
    const name = w.transcripts.nameOf(FERRET, 'sess-1');
    const named = await acpTailFile(w.runner, FERRET);
    if (named === undefined) throw new Error('no record file');
    // The host reads the runner's records as the lines they are in the file, at the moment it reads.
    const files = memoryFiles();
    const bridge = async (): Promise<void> => {
      const read = await w.state.records(ACP_TRANSCRIPTS, name);
      files.replace(
        named.file,
        read.records.map(record => `${JSON.stringify({ format: 1, ...(record as object) })}\n`).join(''),
      );
    };
    const clock = fixedClock();
    const process = createTailProcess({
      db: sqliteDouble(),
      clock,
      boot: 'boot-1',
      files,
      halves: [acpTailImplementation, ferretryAcpTailImplementation],
      masker: literalMasker(),
      emit: () => undefined,
      send: { deliver: () => true, settled: () => undefined, proof: () => undefined },
    });
    process.start();
    const mirror = {
      attach: async (
        ferret: string,
        harness: string,
        file: string,
        more?: { format?: string | undefined; unsettled?: true },
      ) => {
        // Where the supervisor hands over: what the host reads is what is in the file now.
        await bridge();
        if (file === OTHER) files.append(OTHER, '');
        await process.handlers['tails.attach']?.({
          ferretId: ferret,
          harness,
          file,
          ...(more?.format === undefined ? {} : { format: more.format }),
          ...(more?.unsettled === true ? { unsettled: true } : {}),
        });
        return null;
      },
      detach: async () => undefined,
      unlink: () => undefined,
      link: async () => true,
    };
    let roster: RosterItem[] = [
      { ferretId: FERRET, harness: 'kiro', file: named.file, format: ACP_RECORDS, settled: named.settled },
    ];
    const listeners = new Set<() => void>();
    const supervisor = createTailSupervisor({
      clock,
      mirror: mirror as never,
      roster: { list: () => roster, onChange: l => (listeners.add(l), () => void listeners.delete(l)) },
      peer: () => ({}) as never,
    });
    // The host's own timers run on a driven clock: it is moved on while the test waits.
    const ticking = setInterval(() => void clock.advance(200), 5);
    try {
      supervisor.onState('up');
      await supervisor.settled();
      await w.runner.deliver(started.value.handle, { text: 'go' });
      await until(async () => !(await w.runner.alive(started.value.handle)));

      // The route switches: the roster now names another file.
      roster = [{ ferretId: FERRET, harness: 'kiro', file: OTHER, format: ACP_RECORDS }];
      for (const listener of [...listeners]) listener();
      // The runner says the file is written; the switch waits for it. The 15 s bound is never reached.
      await supervisor.settled();
      for (let turn = 0; turn < 40; turn += 1) await new Promise(resolve => setTimeout(resolve, 5));
    } finally {
      clearInterval(ticking);
    }

    const read = await process.handlers['tails.read']?.({ ferretId: FERRET, epoch: 1, after: 0 });
    const rows = read?.ok === true ? (read.value as unknown as { records: TailRecord[] }).records : [];
    expect(rows.map(row => row.text)).toContain('last words');
    expect(rows.some(row => row.recordId.startsWith('gap:'))).toBe(false);
  });
});
