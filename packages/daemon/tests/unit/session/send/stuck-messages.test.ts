import { describe, it } from 'bun:test';
import should from 'should';
import { parseSessionId } from '../../../../src/lib/index.ts';
import { TranscriptTurnAnswer, turnAnsweredInTail } from '../../../../src/lib/session/send/index.ts';
import { idlePromptShown, promptIsReady, readComposer } from '../../../../src/lib/tmux/index.ts';
import { capture, terminalOverPane } from './real-pane.ts';

/**
 * WHAT HELD MESSAGES FOR HOURS IN DECEMBER 2026. Each screen has the shape of a real one of Claude Code 2.1.353 (its rows, its breaks, its
 * cursor) with made-up words. A message that is stuck when the daemon is updated comes out by the same reading: one Enter, never a second typing.
 */
const ID = parseSessionId('session-1');

describe('an answer that says "sign in"', () => {
  const pane = capture('claude-2.1.353-answer-says-sign-in');

  it('leaves its own idle composer ready', async () => {
    should(promptIsReady(pane.visible, pane.cursorY, pane.cursorX)).be.true();
    should(idlePromptShown(pane.visible)).be.true();
    should((await terminalOverPane(pane).terminal.observe(ID)).promptReady).be.true();
  });

  it('leaves it ready under a named session, whose name stands in the rule above the composer, and in Codex', () => {
    const rows = pane.visible.split('\n');
    rows[7] = `──── [garden] ${'─'.repeat(60)}`;
    should(promptIsReady(rows.join('\n'), pane.cursorY, pane.cursorX)).be.true();
    rows[7] = ' [2 messages, oldest first] [1/2 · message … ─';
    should(promptIsReady(rows.join('\n'), pane.cursorY, pane.cursorX)).be.true();
    should(promptIsReady('• You have to sign in again.\n\n› \n\n  gpt-6.1 · 65% left\n', 2, 2)).be.true();
  });

  it('leaves it ready when the session’s name, the draft or the status line under the box say it', () => {
    const say = (row: number, text: string): string => {
      const rows = pane.visible.split('\n');
      rows[row] = text;
      return rows.join('\n');
    };
    const named = say(7, `${'─'.repeat(50)} [Garden] GitHub Sign In ─`);
    should([named, promptIsReady(named, pane.cursorY, pane.cursorX)]).deepEqual([named, true]);
    const under = say(10, '  👤 someone │ 📂 garden log in page │ 🌿 sign in');
    should([under, promptIsReady(under, pane.cursorY, pane.cursorX)]).deepEqual([under, true]);
    should(idlePromptShown(say(8, '❯ then sign in to the forum'))).be.true();
  });

  it('is not a sign-in screen; a real one is never ready, whatever prompt-shaped row it draws', () => {
    for (const screen of [
      ' Sign in to continue\n\n ❯ 1. Account with a subscription\n   2. API key\n',
      ' Please log in\n\n❯ Yes, open the browser\n  No, exit\n',
      ' Log in with your account\n\n > \n',
      `${'─'.repeat(40)}\n Sign in\n❯ Continue\n`,
      // Text that touches the composer is the screen's own question, not the conversation.
      `Paste the code to sign in:\n${'─'.repeat(40)}\n❯ \n${'─'.repeat(40)}\n`,
      'Sign in with ChatGPT\n› \n',
    ])
      should([screen, promptIsReady(screen), idlePromptShown(screen)]).deepEqual([screen, false, false]);
  });

  it('is read whole when rows that no draft has stand between the rules', () => {
    const odd = ['Sign in', '', '─'.repeat(20), '❯ ', 'not a draft row', '─'.repeat(20)].join('\n');
    should(idlePromptShown(odd)).be.false();
    should(idlePromptShown('Sign in\n\nno composer at all\n')).be.false();
  });
});

describe('a message with a "|" at the edge of a drawn row', () => {
  const TEXT = [
    '[message · action from ferret rosa (session m0000000-00000001) — not from the owner] To reply: fy send rosa "<reply>"',
    'https://example.com/garden/pull/57 | d5feca47aa14b1c190b0aaaf47253a501c2f54a2 | READY | beans T/P/F',
    '| row | beans | peas |',
    '438/438/0; 12 red rows | mark DRAFT, combined run waits for 193.',
  ].join('\n');
  const pane = capture('claude-2.1.353-draft-row-ends-in-bar');

  it('reads back as it was typed, bars and all', () => {
    const read = readComposer(pane.visible, { x: pane.cursorX, y: pane.cursorY });
    should(read?.text.replace(/\s+/gu, ' ')).equal(TEXT.replace(/\s+/gu, ' '));
  });

  it('is seen as our own message still in the box and gets its Enter, and is typed no second time', async () => {
    const { terminal, keys } = terminalOverPane(pane);
    should(await terminal.heldAt(ID, TEXT)).equal('composer');
    // This pane never moves, so the box still holds it afterwards; what counts is the one key.
    should(await terminal.submitComposer(ID, TEXT, true)).equal('holding');
    should(keys).deepEqual(['Enter']);
  });

  it('gets no Enter when a person has written behind it', async () => {
    const more = capture('claude-2.1.353-draft-row-ends-in-bar', {
      visible: text => text.replace('waits for 193.', 'waits for 193. and mine'),
    });
    const { terminal, keys } = terminalOverPane(more);
    should(await terminal.submitComposer(ID, TEXT, true)).equal('absent');
    should(keys).be.empty();
  });

  it('still loses the frame of a composer that is drawn in a box', () => {
    const boxed = ['╭──────────╮', '│ > one |  │', '│   two    │', '╰──────────╯'].join('\n');
    should(readComposer(boxed)?.text).equal('one |\ntwo');
  });
});

describe('whether cutting the running turn keeps it', () => {
  const line = (record: object): string => JSON.stringify(record);
  const prompt = line({ type: 'user', message: { role: 'user', content: 'Plant the beans.' } });
  const blocks = (type: string, ...types: string[]): string =>
    line({ type, message: { content: types.map(kind => ({ type: kind })) } });
  const cases: readonly (readonly [string, readonly string[], boolean])[] = [
    ['nothing after the prompt', [blocks('assistant', 'text'), prompt], false],
    ['only a thought after it', [prompt, blocks('assistant', 'thinking')], false],
    ['a word after it', [prompt, blocks('assistant', 'text')], true],
    [
      'a tool call and its result after it',
      [prompt, blocks('assistant', 'tool_use'), blocks('user', 'tool_result')],
      true,
    ],
    ['a prompt with a picture', [blocks('assistant', 'text'), blocks('user', 'text', 'image')], false],
    [
      'a subagent’s word only',
      [prompt, line({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'text' }] } })],
      false,
    ],
    [
      'the harness’s own note after the answer',
      [prompt, blocks('assistant', 'text'), line({ type: 'user', isMeta: true, message: { content: 'note' } })],
      true,
    ],
    [
      'records of other kinds',
      [prompt, line({ type: 'attachment' }), 'null', '7', line({ type: 'assistant', message: { content: [null] } })],
      false,
    ],
    ['a cut first line and no prompt in reach', ['ent":"x"}', blocks('assistant', 'tool_use')], true],
    ['nothing at all', [''], false],
  ];
  for (const [name, records, answered] of cases)
    it(`${name}: ${answered ? 'answered' : 'not answered'}`, () => {
      should(turnAnsweredInTail(records.join('\n'))).equal(answered);
    });

  it('reads the session’s own transcript, and an unreadable one is no answer', async () => {
    const asked: number[] = [];
    const over = (text: string | undefined) =>
      new TranscriptTurnAnswer({ tail: async (_id, bytes) => (asked.push(bytes), text) }, 64);
    should(await over([prompt, blocks('assistant', 'text')].join('\n')).answered(ID)).be.true();
    should(await over(prompt).answered(ID)).be.false();
    should(await over(undefined).answered(ID)).be.false();
    should(asked).deepEqual([64, 64, 64]);
    const broken = new TranscriptTurnAnswer({ tail: async () => await Promise.reject(new Error('EACCES')) });
    should(await broken.answered(ID)).be.false();
  });
});
