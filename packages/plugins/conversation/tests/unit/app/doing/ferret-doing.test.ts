/**
 * WHAT A FERRET DOES (`ferrets.doing`): the newest row that says something, in the chat's own words. A tool run reads as the
 * collapsed line says it ("Bash, Edit ×2"); the person's own message, notes, slash commands and a line that names a path are never
 * a step.
 */
import { describe, expect, it } from 'bun:test';
import { isFerretsDoing } from '@ferretry/core-ferrets/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { InstantSchema } from '@ferretry/std';
import { readConversationRows } from '../../../../app/chat/conversation-rows.ts';
import { DOING_ROWS, doingOfRows, readDoing, sentenceOf } from '../../../../app/doing/ferret-doing.ts';
import { doingFor } from '../../../../app/doing/ferret-doing-hook.ts';
import { logRow } from '../../../support/chat-log-rows.ts';

const AT = InstantSchema.parse('2026-12-23T10:00:00.000Z');
const say = (seq: number, text: string) => logRow(seq, 'assistant-text', text, { at: AT });
const person = (seq: number, text: string) => logRow(seq, 'user', text, { at: AT });
const call = (seq: number, name: string, input: unknown) =>
  logRow(seq, 'tool-call', JSON.stringify(input), { at: AT, tool: { name, id: `c${seq}` } });
/** A client whose every call answers (or refuses) as the test says. */
const answering = (answer: () => Promise<unknown>): Pick<PluginClient, 'call'> => ({
  call: async <Answer = unknown>(): Promise<Answer> => (await answer()) as Answer,
});
const done = (seq: number, id: string, text: string) =>
  logRow(seq, 'tool-result', text, { at: AT, tool: { name: 'x', id } });

describe('the line a conversation says', () => {
  it('is the first line of the ferret’s last message, without markdown marks', () => {
    expect(doingOfRows([say(1, '## Reading the pairing guide\nthen the tests')])).toBe('Reading the pairing guide');
    expect(sentenceOf('**Done:** the export is rebuilt.')).toBe('Done: the export is rebuilt.');
    expect(sentenceOf('```\nrm -rf x\n```\nAfter that I wrote it')).toBe('After that I wrote it');
  });

  it('is the kind of work in plain words when it has said nothing, never the command, the file or the output', () => {
    const rows = [
      call(2, 'Bash', { command: 'cat /home/kirin/secret/plan.txt && curl http://x' }),
      done(3, 'c2', 'a very long output'),
      call(4, 'Edit', { file_path: '/home/kirin/work/a.ts', old_string: 'a', new_string: 'b' }),
      call(5, 'Edit', { file_path: '/home/kirin/work/b.ts', old_string: 'a', new_string: 'b' }),
    ];
    const line = doingOfRows(rows);
    expect(line).toBe('Editing files');
    expect(line).not.toContain('/home');
    expect(line).not.toContain('curl');
  });

  it('prefers what it said over its tools, before or after them: "Bash" tells a person nothing', () => {
    expect(doingOfRows([call(1, 'Bash', { command: 'ls' }), say(2, 'Found it.')])).toBe('Found it.');
    expect(
      doingOfRows([say(1, 'Rebuilding the totals row'), call(2, 'Bash', { command: 'ls' }), call(3, 'Edit', {})]),
    ).toBe('Rebuilding the totals row');
  });

  it('stays in this turn: what it said before the person’s last message is about the last request', () => {
    expect(doingOfRows([say(1, 'Done.'), person(2, 'now the totals'), call(3, 'Bash', { command: 'ls' })])).toBe(
      'Running commands',
    );
    expect(doingOfRows([say(1, 'Done.'), person(2, 'now the totals')])).toBeUndefined();
  });

  it('never shows the person’s own message as a step, and says nothing when only the person spoke', () => {
    expect(doingOfRows([person(1, 'hello'), person(2, 'are you there?')])).toBeUndefined();
  });

  it('skips system notes and slash commands, and a line that names a path on the machine', () => {
    expect(
      doingOfRows([
        say(1, 'Checking the build'),
        logRow(2, 'note', 'Context compacted', { at: AT }),
        person(3, '/model opus'),
        say(4, '/home/kirin/Workspace/ledger/src/export.ts'),
      ]),
    ).toBe('Checking the build');
    expect(doingOfRows([say(1, '/home/kirin/Workspace/x')])).toBeUndefined();
  });
});

describe('reading it', () => {
  const page = (rows: readonly unknown[]) => ({ rows, next: null, below: 'start', head: null });

  it('asks the newest page of the conversation, quietly, for the few rows it needs', async () => {
    const seen: { route: string; init: unknown }[] = [];
    const client: Pick<PluginClient, 'call'> = {
      call: async <Answer = unknown>(route: string, init?: unknown): Promise<Answer> => {
        seen.push({ route, init });
        return page([say(1, 'Reading the guide')]) as Answer;
      },
    };
    expect(await readDoing(client, 'zoe')).toBe('Reading the guide');
    expect(seen).toEqual([
      {
        route: 'GET /v1/ferrets/:ferretId/conversation-rows',
        init: { params: { ferretId: 'zoe' }, query: { max: String(DOING_ROWS) }, quiet: true },
      },
    ]);
  });

  it('rejects when the machine cannot be read or sends rows that cannot be read, so the old line stays', async () => {
    await expect(
      readDoing(
        answering(() => Promise.reject(new Error('refused'))),
        'zoe',
      ),
    ).rejects.toThrow();
    await expect(
      readDoing(
        answering(async () => ({ rows: 'nope' })),
        'zoe',
      ),
    ).rejects.toThrow();
  });

  it('is a value Ferrets reads as the hook it offers', async () => {
    const hook = doingFor(answering(async () => page([say(1, 'On it')])));
    expect(isFerretsDoing(hook)).toBe(true);
    expect(await hook.doing('zoe')).toBe('On it');
    expect(readConversationRows([])).toEqual([]);
  });
});
