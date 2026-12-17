import { describe, expect, test } from 'bun:test';
import type { RunnerReplyPane } from '@ferretry/core-ferrets/contract';
import type { FerretId } from '@ferretry/kernel/contract';
import type { ReplyTurn } from '@ferretry/std';
import type { HarnessContext } from '../../daemon/harness/parts/context.ts';
import { draftPart } from '../../daemon/harness/parts/draft.ts';

const FERRET = 'f1' as FerretId;
const live = new AbortController().signal;
const pane = (screen: string, more: Partial<RunnerReplyPane> = {}): RunnerReplyPane => ({
  alive: true,
  dead: false,
  activeWork: false,
  columns: 100,
  screen,
  ...more,
});
const SCREEN = '› go\n\n• Let me look at the files.\n\n› Ask Codex to do anything\n\n  fake-model default';

function part(shown: RunnerReplyPane | undefined, turn: ReplyTurn | undefined) {
  const asked: string[] = [];
  const context = {
    options: { replyPane: async () => shown },
    rollouts: {
      replyTurn: async (ferret: string) => {
        asked.push(ferret);
        return turn;
      },
    },
  } as unknown as HarnessContext;
  return { part: draftPart(context), asked };
}

describe('the Codex pane draft', () => {
  test('drafts the cell the pane paints under an id of the turn and the messages the rollout holds, with no Working row drawn', async () => {
    const { part: draft } = part(pane(SCREEN), {
      turn: '2026-12-17T10:00:00.000Z',
      landed: 1,
      newest: 'Something else',
    });
    expect(await draft.replyDraft!(FERRET, live)).toEqual({
      id: '2026-12-17T10:00:00.000Z:1',
      text: 'Let me look at the files.',
    });
  });

  test('a rollout that proves no turn names the draft "unproved" and covers nothing', async () => {
    const { part: draft } = part(pane(SCREEN), undefined);
    expect(await draft.replyDraft!(FERRET, live)).toEqual({ id: 'unproved:0', text: 'Let me look at the files.' });
  });

  test('a message the rollout’s newest one already opens has landed and is not drafted again', async () => {
    const { part: draft } = part(pane(SCREEN), {
      turn: '2026-12-17T10:00:00.000Z',
      landed: 1,
      newest: 'Let me look at the files. And then more.',
    });
    expect(await draft.replyDraft!(FERRET, live)).toBeUndefined();
  });

  test('offers nothing without a pane to read, at a dead pane, for an aborted ask, or when the pane paints no reply', async () => {
    const turn = { turn: 't', landed: 0, newest: undefined };
    expect(await part(undefined, turn).part.replyDraft!(FERRET, live)).toBeUndefined();
    expect(await part(pane(SCREEN, { dead: true }), turn).part.replyDraft!(FERRET, live)).toBeUndefined();
    expect(await part(pane(SCREEN, { alive: false }), turn).part.replyDraft!(FERRET, live)).toBeUndefined();
    expect(await part(pane(SCREEN), turn).part.replyDraft!(FERRET, AbortSignal.abort())).toBeUndefined();
    const idle = part(pane('› go\n\n• Worked on it.\n\n  Worked for 3s • 01:42\n\n› Ask Codex'), turn);
    expect(await idle.part.replyDraft!(FERRET, live)).toBeUndefined();
    expect(idle.asked).toEqual([]);
    const none = draftPart({ options: {}, rollouts: {} } as unknown as HarnessContext);
    expect(await none.replyDraft!(FERRET, live)).toBeUndefined();
  });
});
