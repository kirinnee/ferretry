/**
 * THE WHOLE WAY of "a helper's turn ended without done" for a CLAUDE helper: the REAL daemon (its own wiring, state store, launch,
 * hook reports, pane and transcript reads, route), the REAL `fy` (`fy wait`, `fy send`, `fy signal done`), and the very hook commands
 * the daemon hands Claude, run by a stand-in `claude` around its turns (`support/claude-turns.ts`). No real Claude is on the test
 * servers: what its own `Stop` hook is given is measured by hand on the real program. The rows: `support/over-rows.ts`.
 */
import { afterAll, beforeAll, describe, setDefaultTimeout } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { overRows, overRowsOfTheDaemon } from '../support/over-rows.ts';
import { eventually, OverWorld, ScriptedModel } from '../support/over-world.ts';

setDefaultTimeout(900_000);

const CLAUDE = path.resolve(import.meta.dir, '../support/claude-turns.ts');
const model = new ScriptedModel();
let server: ReturnType<typeof serve> | undefined;
let world: OverWorld | undefined;
let lead = '';

const serve = () =>
  Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    idleTimeout: 120,
    async fetch(request) {
      const { messages, called } = (await request.json()) as { messages: string[]; called: boolean };
      return Response.json(await model.answer(messages, called));
    },
  });

beforeAll(async () => {
  server = serve();
  const port = String(server.port);
  world = await OverWorld.start('claude-code', model, {
    signedInToClaude: true,
    seed: async ({ bin }) => {
      const words = [
        '#!/bin/sh',
        'case "$1" in --version | -v) echo "2.1.353 (Claude Code)"; exit 0 ;; esac',
        // Only a launch of a conversation opens the screen; any other call of the program has nothing to say here.
        'case " $* " in *" --session-id "* | *" --resume "*) ;; *) exit 0 ;; esac',
        `exec "${process.execPath}" "${CLAUDE}" ${port} "$@"`,
        '',
      ];
      await writeFile(path.join(bin, 'claude'), words.join('\n'), { mode: 0o755 });
    },
  });
  lead = await world.ferret('LEAD', 'hello');
  await eventually(
    'the lead answered',
    () => model.kindsOf('LEAD').length >= 1,
    () => `${model.story()}\n${world?.daemon.logs().slice(-3000) ?? ''}`,
  );
});

afterAll(async () => {
  await world?.daemon.stop();
  await server?.stop(true);
});

describe('a Claude helper whose turn ended without done, the whole way (SIT)', () => {
  overRows(() => ({ world: world as OverWorld, lead }));
  overRowsOfTheDaemon(() => ({ world: world as OverWorld, lead }));
});
