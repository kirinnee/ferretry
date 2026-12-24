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
      turn: '2026-12-17T10:00:00.000Z',
      text: 'Let me look at the files.',
    });
  });

  test('a rollout that proves no turn offers no draft: there is no id that tells one block from the next, nor a landed one', async () => {
    const { part: draft, asked } = part(pane(SCREEN), undefined);
    expect(await draft.replyDraft!(FERRET, live)).toBeUndefined();
    expect(asked).toEqual([FERRET]);
  });

  test('two blocks of one turn are two drafts, and a new short block that opens the landed one is still drafted', async () => {
    const turn = { turn: 't0', landed: 1, newest: 'Let me check the file first.' };
    const short = '› go\n\n• Let me\n\n› Ask Codex to do anything';
    expect(await part(pane(short), turn).part.replyDraft!(FERRET, live)).toEqual({
      id: 't0:1',
      turn: 't0',
      text: 'Let me',
    });
    expect(await part(pane(short), { ...turn, landed: 2 }).part.replyDraft!(FERRET, live)).toEqual({
      id: 't0:2',
      turn: 't0',
      text: 'Let me',
    });
  });

  test('a message the rollout’s newest one already opens has landed and is not drafted again', async () => {
    const { part: draft } = part(pane(SCREEN), {
      turn: '2026-12-17T10:00:00.000Z',
      landed: 1,
      newest: 'Let me look at the files.',
    });
    expect(await draft.replyDraft!(FERRET, live)).toBeUndefined();
  });

  test('a screen older than the rollout is never the next message', async () => {
    let turn: ReplyTurn = { turn: 't0', landed: 0 };
    let screen = SCREEN;
    const draft = draftPart({
      options: { replyPane: async () => pane(screen) },
      rollouts: { replyTurn: async () => turn },
    } as unknown as HarnessContext);
    expect((await draft.replyDraft!(FERRET, live))?.id).toBe('t0:0');
    // Two messages land before the screen is painted again.
    const recent = ['Let me look at the files.', 'Two of them.'];
    turn = { turn: 't0', landed: 2, newest: 'Two of them.', recent };
    expect(await draft.replyDraft!(FERRET, live)).toBeUndefined();
    screen = '› go\n\n• Now the third\n\n› Ask Codex to do anything';
    expect(await draft.replyDraft!(FERRET, live)).toEqual({ id: 't0:2', turn: 't0', text: 'Now the third' });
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
