/**
 * NO COMMAND LOOPS SHOWS IS TYPED BY HAND (B2 ruling 5). Every `fy ...` command in the lead's instruction file and in the TEXT
 * Loops produces (owner items, a lead message, the `fy watch show` status line, the cards) must be one the single table
 * `SHOWN_COMMANDS` builds; the files that produce text must hold no `fy <word> <word>` of their own; and every key of the table
 * must be run against a real daemon by `tests/integration/shown-commands-run.test.ts`. A command cannot be added without being run.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { ensureDom, mount, type Mounted } from '@ferretry/app/testing';
import { heldAskKey, watchAskKey } from '../../contract/ask-keys.ts';
import { SHOWN_COMMANDS } from '../../contract/shown-commands.ts';
import { loopsAskRenderer } from '../../app/features/ask-cards/renderer.tsx';
import { tripAsk } from '../../daemon/lib/rounds/breaker.ts';
import { heldClosedMessages, heldItemContext, watchItemContext } from '../../daemon/lib/items/texts.ts';
import { buildWatchVerbs } from '../../cli/lib/watch-commands.ts';
import { DIGEST, fakeClient, flush, heldTask, refused, watchRow } from './app/ask-cards-rig.ts';

ensureDom();
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const PACKAGE = path.resolve(import.meta.dir, '../..');
const TASK = 'F12';
/** What every command of the table reads as for the task, placeholders left as they are. */
const SHOWN = new Set(Object.values(SHOWN_COMMANDS).flatMap(build => [build(TASK), build('<task>')]));

/** Every `fy watch|round|task <verb> <task>` with its flags, as written in a text (backticked or not). */
const COMMAND =
  /\bfy (?:(?:watch|round|task) [a-z]+ (?:F\d+|<task>)(?: work| yes)?(?: <issue>)?|loop halt)(?: --clear\b| --[a-z]+ (?:"[^"]*"|<[^>\s]+>|[^\s`"<-][^\s`"<]*))*/gu;
const commandsIn = (text: string): string[] => [...text.matchAll(COMMAND)].map(found => found[0]);

/** Commands found in `text`, each of which must be the table's. */
const expectShown = (text: string): string[] => {
  const found = commandsIn(text);
  for (const command of found) expect(SHOWN.has(command), `"${command}" is not built by SHOWN_COMMANDS`).toBe(true);
  return found;
};

describe('the instruction file shows only the table’s commands', () => {
  test.each(['instructions/watches.md', '../rounds/instructions/loops.md'])(
    'every backticked fy command of %s is one of SHOWN_COMMANDS',
    file => {
      const text = readFileSync(path.join(PACKAGE, file), 'utf8');
      const ticked = [...text.matchAll(/`(fy [^`]+)`/gu)].map(found => found[1] as string);
      expect(ticked.length).toBeGreaterThan(0);
      for (const command of ticked)
        expect(SHOWN.has(command), `"${command}" is not built by SHOWN_COMMANDS`).toBe(true);
    },
  );
});

describe('the text Loops produces shows only the table’s commands', () => {
  test('the owner item of a watch shows none: he presses', () => {
    const found = expectShown(
      watchItemContext({ taskTitle: 'The site is up', purpose: 'So that nobody finds it down.' }),
    );
    expect(found.length).toBe(0);
  });

  test('the owner item of a stopped loop shows none: he presses', () => {
    const found = expectShown(heldItemContext({ round: 3, words: 'three rounds ended on one finding.' }));
    expect(found.length).toBe(0);
  });

  test('what a lead is told when the item of a stopped loop closes, for every stage and mover', () => {
    const movers = [undefined, { kind: 'owner' }, { kind: 'ferret', name: 'maple' }, { kind: 'daemon' }] as const;
    let shown = 0;
    for (const stage of ['work', 'parked', 'dropped', 'done', undefined])
      for (const by of movers)
        for (const message of heldClosedMessages({
          task: TASK,
          stage,
          reason: 'why not',
          by,
          holder: 'maple',
          ownerFerret: 'rowan',
        }))
          shown += expectShown(message.text).length;
    expect(shown).toBeGreaterThan(0);
  });

  test('the breaker’s question to the owner: why and context', () => {
    const ask = tripAsk({
      task: TASK,
      generation: 1,
      round: 3,
      outcome: { stage: 'stalled', reasons: [], text: 'The rounds ended.' } as never,
      choices: [],
      board: { moved: true },
    });
    expect(expectShown(ask.context).length).toBe(4);
  });

  test('`fy watch show` of a pending watch names the approve command', async () => {
    const { client } = fakeClient({ 'GET /v1/watches/:task': () => watchRow() });
    let out = '';
    const write = (text: string): void => {
      out += text;
    };
    const io = { out: write, err: write };
    const verbs = buildWatchVerbs(client as never, io as never);
    const code = await verbs['watch show']({ args: [TASK], options: {} } as never);
    expect(code).toBe(0);
    expect(expectShown(out.replaceAll(DIGEST, '<digest>')).length).toBe(1);
  });
});

describe('the cards show only the table’s commands', () => {
  const draw = async (client: ReturnType<typeof fakeClient>['client'], raiseKey: string) => {
    const Card = loopsAskRenderer(client);
    mounted = await mount(createElement(Card, { value: { raiseKey, subject: 'A card', ask: 'A5' } }));
    await flush();
    return mounted.container.textContent ?? '';
  };
  const unreadable = () => {
    throw refused(500, 'the daemon is busy');
  };

  test('the watch card, readable and unreadable', async () => {
    const readable = fakeClient({ 'GET /v1/watches/:task': () => watchRow() });
    expectShown((await draw(readable.client, watchAskKey(TASK, DIGEST))).replaceAll(DIGEST, '<digest>'));
    await mounted?.unmount();
    mounted = null;
    const fallback = fakeClient({ 'GET /v1/watches/:task': unreadable });
    // The fallback is the card that cannot show the live watch: it must name show, approve and stop, each the table's.
    expect(expectShown(await draw(fallback.client, watchAskKey(TASK, DIGEST))).length).toBe(3);
  });

  test('the stopped-loop card, readable and unreadable', async () => {
    const readable = fakeClient({ 'GET /v1/board/tasks/:taskId': () => ({ task: heldTask() }) });
    expectShown(await draw(readable.client, heldAskKey(TASK, 1, 3)));
    await mounted?.unmount();
    mounted = null;
    const fallback = fakeClient({ 'GET /v1/board/tasks/:taskId': unreadable });
    expect(expectShown(await draw(fallback.client, heldAskKey(TASK, 1, 3))).length).toBeGreaterThan(0);
  });
});

describe('no source file that produces a shown text holds a command of its own', () => {
  const list = (folder: string, extension: string): string[] =>
    readdirSync(path.join(PACKAGE, folder))
      .filter(name => name.endsWith(extension))
      .map(name => path.join(folder, name));
  const SOURCES = [
    'daemon/lib/items/texts.ts',
    'daemon/lib/rounds/breaker.ts',
    'daemon/lib/rounds/runner.ts',
    'cli/lib/watch-commands.ts',
    'daemon/lib/watch/step.ts',
    ...list('app/features/ask-cards', '.tsx'),
    ...list('app/lib', '.ts'),
    ...list('app/views', '.tsx'),
  ];

  test('the list reaches real files', () => {
    expect(SOURCES.length).toBeGreaterThan(10);
    for (const source of SOURCES) expect(readFileSync(path.join(PACKAGE, source), 'utf8').length).toBeGreaterThan(0);
  });

  test.each(SOURCES)('%s has no literal `fy <word> <word>` outside comments', source => {
    const code = readFileSync(path.join(PACKAGE, source), 'utf8')
      .split('\n')
      .filter(line => !/^\s*(?:\/\/|\/\*|\*)/u.test(line));
    const hits = code.filter(line => /\bfy [a-z][a-z-]* [a-z][a-z-]*/u.test(line));
    expect(hits, `${source} shows a command of its own: build it in contract/shown-commands.ts`).toEqual([]);
  });
});

describe('rounds and loop texts', () => {
  // Lines that show a command today (they must move to SHOWN_COMMANDS, and each command must be run by the real-daemon test):
  //   ../rounds/cli/lib/round-commands.ts:227  (usage of `fy round rule`)       -> SHOWN_COMMANDS.roundRule
  //   ../rounds/cli/lib/render.ts:29 (`fy loop halt --clear` banner)   -> SHOWN_COMMANDS.loopHalt
  //   daemon/lib/reconcile.ts:127    (`fy loop halt --clear` reason)   -> SHOWN_COMMANDS.loopHalt
  //   (daemon/lib/rounds/prompts.ts, the helper role prompts, is out of this scan by ruling.)
  const SOURCES = ['../rounds/cli/lib/round-commands.ts', '../rounds/cli/lib/render.ts', 'daemon/lib/reconcile.ts'];
  test.each(SOURCES)('%s has no literal `fy <word> <word>` outside comments', source => {
    const code = readFileSync(path.join(PACKAGE, source), 'utf8')
      .split('\n')
      .filter(line => !/^\s*(?:\/\/|\/\*|\*)/u.test(line));
    const hits = code.filter(line => /\bfy [a-z][a-z-]* [a-z][a-z-]*/u.test(line));
    expect(hits, `${source} shows a command of its own: build it in contract/shown-commands.ts`).toEqual([]);
  });
});

describe('every command of the table is run against a real daemon', () => {
  test('the real-daemon test exists (its last test says every key ran, as the one it is for)', () => {
    const run = readFileSync(path.join(PACKAGE, 'tests/integration/shown-commands-run.test.ts'), 'utf8');
    expect(run).toContain('every key of the table was run');
  });
});
