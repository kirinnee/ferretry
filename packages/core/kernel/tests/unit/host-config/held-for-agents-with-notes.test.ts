/**
 * The two things a def can say about a file, side by side: the train's `notes` (a key that does nothing yet, each with its own
 * fix) and `refuses` (a key a save may not newly carry), and this change's `heldForAgents` (a program that would start in every
 * ferret). Neither may hide the other. A held file still carries the notes of its waiting text; a refusal still comes before a
 * hold, for an agent's write and for a person's; and the first start's adoption keeps the notes.
 */
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { defineConfig } from '../../../contract/index.ts';
import { evaluateConfig } from '../../../host/config/evaluate.ts';
import { createConfigFiles } from '../../../host/config/service.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { captureLog, HOME, manualClock, TEST_ETAG_KEY } from './support.ts';

const def = defineConfig({
  collection: 'progs',
  name: /^[a-z]{1,20}$/,
  schema: z.strictObject({ command: z.string(), dead: z.array(z.string()).default([]) }),
  axis: 'configure',
  loosens: () => [],
  heldForAgents: (before, after) =>
    after !== undefined && before?.command !== after.command
      ? [{ words: `starts ${after.command}`, plain: 'starts a program' }]
      : [],
  notes: written =>
    (written as { dead?: string[] } | undefined)?.dead?.includes('dormant') === true
      ? [{ message: 'dead names "dormant", which is not active yet', fix: 'take "dormant" out of dead' }]
      : [],
  refuses: (before, after) =>
    after.dead.includes('forbidden') && before?.dead.includes('forbidden') !== true
      ? [{ message: 'dead may not name "forbidden"', fix: 'take "forbidden" out of dead' }]
      : [],
});

const evaluate = (text: string, adopt = false) =>
  evaluateConfig({
    def,
    path: 'progs/tool.yaml',
    disk: { kind: 'text', text },
    accepted: undefined,
    digest: value => `sha:${value.length}`,
    binary: 'fy',
    ...(adopt ? { adoptHeldForAgents: true } : {}),
  });

describe('notes and the hold on programs on one file', () => {
  test('a file that waits for the owner still carries the notes of its waiting text', () => {
    const waiting = evaluate('command: tool\ndead: [dormant]\n');

    expect(waiting.state).toBe('pending');
    expect(waiting.held?.sentences.join(' ')).toContain('tool');
    expect(waiting.issues).toEqual([
      expect.objectContaining({
        severity: 'warning',
        message: 'dead names "dormant", which is not active yet',
        fix: 'take "dormant" out of dead',
      }),
    ]);
  });

  test('the first start takes the file as in effect and keeps the notes', () => {
    const adopted = evaluate('command: tool\ndead: [dormant]\n', true);

    expect(adopted.state).toBe('ok');
    expect(adopted.held).toBeUndefined();
    expect(adopted.issues).toEqual([
      expect.objectContaining({ message: 'dead names "dormant", which is not active yet' }),
    ]);
  });
});

describe('a refusal and the hold on programs on one write', () => {
  async function started() {
    const fs = createMemoryHostFs();
    const files = createConfigFiles({
      home: HOME,
      fs,
      clock: manualClock(),
      log: captureLog(),
      binary: 'fy',
      etagKey: TEST_ETAG_KEY,
      defs: [{ plugin: 'progs', def }],
      judge: () => false,
    });
    await files.reload();
    return files;
  }
  const writeBy = async (files: Awaited<ReturnType<typeof started>>, text: string, by: 'agent' | 'person', name = 'tool') =>
    await files.write(
      'progs',
      def,
      name,
      text,
      by === 'agent' ? { byAgent: true } : { byPerson: true, confirmedLoosening: true },
    );

  test('a save that names a refused key is refused first, for an agent and for a person', async () => {
    const files = await started();

    for (const by of ['agent', 'person'] as const) {
      const answer = await writeBy(files, 'command: tool\ndead: [forbidden]\n', by);
      expect(answer.kind).toBe('refused');
      expect(JSON.stringify((answer as { issues?: readonly { message: string }[] }).issues?.map(issue => issue.message))).toContain(
        'dead may not name',
      );
    }
    expect(files.status().held).toEqual([]);
  });

  test('a save that is not refused is held for an agent, in effect for a person', async () => {
    const files = await started();

    const agent = await writeBy(files, 'command: tool\n', 'agent');
    expect(agent.kind).toBe('held');
    expect(
      files
        .port('progs')
        .collection(def as never)
        .get('tool'),
    ).toBeUndefined();

    const person = await writeBy(files, 'command: tool\n', 'person', 'other');
    expect(person.kind).toBe('applied');
    expect(
      files
        .port('progs')
        .collection(def as never)
        .get('other'),
    ).toEqual({ command: 'tool', dead: [] });
  });
});
