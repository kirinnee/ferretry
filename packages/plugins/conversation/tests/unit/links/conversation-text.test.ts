/**
 * What the owner said, read back out of a transcript that also records how each message was delivered:
 * Ferretry's and kteam's turn-file pointers, a harness's reminders and an attachment list. Every
 * transcript and document here is an invented fixture.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { aboutItemText, deliveryText, optionIds } from '@ferretry/core-asks/contract/v2';
import { CONVERSATION_EXCHANGE_TEXT_MAX } from '../../../contract/index.ts';
import {
  handoffDocumentMessage,
  handoffPointerPath,
  firstSpokenBrief,
  handoffPointers,
  isReadableHandoff,
  isWrapperTitle,
  recentExchanges,
  spokenMessages,
  spokenSources,
  spokenText,
  titleWords,
  truncateText,
  withoutDeliveryWrappers,
  wrapperOnlyWords,
} from '../../../daemon/links/lib/conversation-text.ts';
import { deriveTitle } from '../../../daemon/links/lib/conversation-title.ts';
import { renderInitialAttachmentSection } from '../../../daemon/attachments/lib/initial-attachments.ts';
import type { TranscriptEvent } from '../../../daemon/reader/lib/transcript/types.ts';

const pointer = (path: string): string =>
  `Read the file ${path} now, then carefully follow every instruction inside it. This is your complete task for this turn.`;
const FERRETRY_TURN = '/home/owner/.ferretry/state/sessions/s-1/turns/turn-001.md';
const COORDINATOR_TURN = '/Users/owner/.coordinator/abc-123/turns/turn-001.md';
const COORDINATOR_DOCUMENT = [
  '# kteam teammate contract',
  '',
  'You are in AUTOMODE. Never ask the user a question.',
  '',
  '# Assigned task',
  '',
  'Fix the flaky upload test',
  '',
].join('\n');

const user = (text: string): TranscriptEvent => ({ harness: 'claude', role: 'user', kind: 'message', text });
const assistant = (text: string): TranscriptEvent => ({ harness: 'claude', role: 'assistant', kind: 'message', text });

describe('a hand-off pointer', () => {
  it('should name the document of a Ferretry or a kteam pointer, and nothing for prose', () => {
    // Act & Assert
    should(handoffPointerPath(pointer(FERRETRY_TURN))).equal(FERRETRY_TURN);
    should(handoffPointerPath(`  ${pointer(COORDINATOR_TURN)}\n`)).equal(COORDINATOR_TURN);
    should(handoffPointerPath(`Please: ${pointer(COORDINATOR_TURN)}`)).be.undefined();
    should(handoffPointerPath('Fix the cart')).be.undefined();
  });

  it('should collect every distinct document a transcript points at', () => {
    // Act
    const paths = handoffPointers([
      user(pointer(FERRETRY_TURN)),
      assistant(pointer(COORDINATOR_TURN)),
      user(pointer(FERRETRY_TURN)),
      user(pointer(COORDINATOR_TURN)),
      { harness: 'claude', role: 'user', kind: 'reasoning', text: 'x', format: 'thinking' },
    ]);

    // Assert
    should(paths).deepEqual([FERRETRY_TURN, COORDINATOR_TURN]);
  });

  it('should read a session folder’s documents, and only a coordinator’s turn files in a home', () => {
    // Arrange
    const scope = { roots: ['/home/owner/.ferretry/state/sessions/'], coordinatorHomes: ['/Users/owner'] };

    // Act & Assert
    should(isReadableHandoff(FERRETRY_TURN, scope)).be.true();
    should(isReadableHandoff('/home/owner/.ferretry/state/sessions/s-1/channel/queued-a.md', scope)).be.true();
    should(isReadableHandoff(COORDINATOR_TURN, scope)).be.true();
    should(isReadableHandoff('/Users/owner/.coordinator/abc/turns/turn-001.txt', scope)).be.false();
    should(isReadableHandoff('/Users/owner/.coordinator/abc/deep/turns/turn-001.md', scope)).be.false();
    should(isReadableHandoff('/Users/owner/visible/abc/turns/turn-001.md', scope)).be.false();
    should(isReadableHandoff('/Users/owner/.ssh/id_ed25519', scope)).be.false();
    should(isReadableHandoff('/Users/owner', scope)).be.false();
    should(isReadableHandoff('/Users/ownerx/.coordinator/abc/turns/turn-001.md', scope)).be.false();
    should(isReadableHandoff('/Users/owner/.coordinator/../.ssh/turns/turn-001.md', scope)).be.false();
    should(isReadableHandoff('relative/turns/turn-001.md', scope)).be.false();
    should(isReadableHandoff(FERRETRY_TURN, { roots: ['/'], coordinatorHomes: [] })).be.false();
    should(isReadableHandoff(FERRETRY_TURN, { roots: [], coordinatorHomes: [] })).be.false();
  });
});

describe('a hand-off document', () => {
  it('should give the task under kteam’s contract, and Ferretry’s message without its heading or files', () => {
    // Act & Assert
    should(handoffDocumentMessage(COORDINATOR_DOCUMENT)).equal('Fix the flaky upload test');
    should(
      handoffDocumentMessage(
        '# Assigned task\n\nLook at this\n\nAttached files — open them from these paths:\n- /a/b.png (image/png)\n',
      ),
    ).equal('Look at this');
    should(handoffDocumentMessage('Just a message\n')).equal('Just a message');
  });

  it('should take off the section a start with files appends, so the title is made from the person’s words, never from "Attachments"', () => {
    // Arrange: the first message of a ferret started with a photo, as the start writes it (words, then Ferretry's own section).
    const section = renderInitialAttachmentSection([
      { filename: 'garden.jpg', mime: 'image/jpeg', bytes: 2048, file: '/state/sessions/s-1/attachments/garden.jpg' },
    ]);
    const document = `# Assigned task\n\nCount the red flowers in the garden photo\n${section}`;
    // Act & Assert
    should(handoffDocumentMessage(document)).equal('Count the red flowers in the garden photo');
    const title = deriveTitle(handoffDocumentMessage(document), text => text) ?? '';
    should(title).not.match(/attachments/iu);
    should(title).match(/flowers/iu);
    should(withoutDeliveryWrappers(`Count the red flowers\n${section}`)).equal('Count the red flowers');
  });
});

describe('what the owner said', () => {
  const documents = new Map([[COORDINATOR_TURN, COORDINATOR_DOCUMENT]]);

  it('should drop reminders and an attachment list', () => {
    // Act & Assert
    should(
      withoutDeliveryWrappers(
        '<system-reminder>\nnote\n</system-reminder>\nShip it\n\nAttached files — open them from these paths:\n- /x.txt (text/plain)',
      ),
    ).equal('Ship it');
  });

  it('should replace a pointer with its document, and say nothing for one it could not read', () => {
    // Act & Assert
    should(spokenText(pointer(COORDINATOR_TURN), documents)).equal('Fix the flaky upload test');
    should(spokenText(pointer(FERRETRY_TURN), documents)).be.undefined();
    should(spokenText(pointer(FERRETRY_TURN))).be.undefined();
  });

  it('should say nothing for a CLI’s own block, an interruption or an empty message', () => {
    // Act & Assert
    should(spokenText('<command-name>/clear</command-name>')).be.undefined();
    should(spokenText('<system-reminder>only this</system-reminder>')).be.undefined();
    should(spokenText('[Request interrupted by user]')).be.undefined();
    should(spokenText('[Request interrupted by user for tool use]')).be.undefined();
    should(spokenText('   \n ')).be.undefined();
    should(spokenText('Fix   the\ncart')).equal('Fix the cart');
  });

  it('should list each message that said something, in order', () => {
    // Act
    const spoken = spokenMessages(
      [
        user(pointer(FERRETRY_TURN)),
        user(pointer(COORDINATOR_TURN)),
        assistant('On it.'),
        user('<environment_context>x</environment_context>'),
        user('Now ship it'),
      ],
      documents,
    );

    // Assert
    should(spoken).deepEqual(['Fix the flaky upload test', 'Now ship it']);
    should(spokenMessages([user('Hello')])).deepEqual(['Hello']);
  });

  it("should never read the harness's own events as the owner's words", () => {
    // Arrange — Claude Code's wording for a subagent's message, which no tag rule catches.
    const harness: TranscriptEvent = {
      ...user('Another Claude session sent a message:\n<agent-message from="a1">\nDone.\n</agent-message>'),
      inputSource: 'harness',
    };

    // Act & Assert
    should(spokenMessages([harness, user('Now ship it')])).deepEqual(['Now ship it']);
    should(recentExchanges([user('one'), assistant('reply one'), harness, assistant('reply two')])).deepEqual([
      { role: 'user', text: 'one' },
      { role: 'assistant', text: 'reply two' },
    ]);
  });
});

/** A reply to an agenda item is told to the ferret whole; a list the owner reads shows the one line of what they did (`replyLineOf`). */
describe('a reply to an agenda item in the owner’s lists', () => {
  const item = {
    id: 'A5',
    title: 'Which bed first',
    questions: [
      {
        question: 'Which bed gets planted first, and with what?',
        choices: [
          { id: 'ferns', label: 'Ferns' },
          { id: 'roses', label: 'Roses' },
        ],
      },
    ],
  };
  const pressed = deliveryText(
    '^A5',
    item.title,
    { effect: 'choose', choice: 'ferns' },
    'host',
    undefined,
    undefined,
    'Ferns',
    item,
  );

  it("should show the last exchanges as the line of what the owner did, and the ferret's own words as they were", () => {
    // Act
    const exchanges = recentExchanges([
      user(pressed),
      assistant('Planting the ferns now.'),
      user(aboutItemText(item, 'and the roses')),
    ]);

    // Assert
    should(exchanges).deepEqual([
      { role: 'user', text: 'Picked "Ferns": Which bed first' },
      { role: 'assistant', text: 'Planting the ferns now.' },
      { role: 'user', text: 'and the roses' },
    ]);
  });

  it('should give the list row the line for its preview and latest, and a plain message as it was', () => {
    // Act & Assert
    should(spokenSources([user('Hello there'), user(pressed)])).deepEqual([
      'Hello there',
      'Picked "Ferns": Which bed first',
    ]);
    should(spokenSources([user('one\ntwo')])).deepEqual(['one\ntwo']);
  });

  it('should never cut a ferret’s label or title, so a mask applied after finds a value across letter 60', () => {
    // Arrange
    const value = `zq-made-up-value-${'x'.repeat(90)}`;
    const label = `Use the key ${value} please`;
    const marked = {
      ...item,
      questions: [{ question: 'Which bed?', choices: [{ id: optionIds([label])[0] ?? '', label }] }],
    };
    const text = deliveryText(
      '^A5',
      item.title,
      { effect: 'choose', choice: optionIds([label])[0] ?? '' },
      'host',
      undefined,
      undefined,
      label,
      marked,
    );

    // Act
    const [message] = recentExchanges([user(text)]);

    // Assert
    should(message?.text.includes(value)).be.true();
    should(message?.text.split(value).join('[x]')).equal('Picked "Use the key [x] please": Which bed first');
  });

  it('should keep the whole text for the title brief the describer reads', () => {
    // Act
    const brief = firstSpokenBrief([user(pressed)], 5_000);

    // Assert
    should(brief).equal(pressed);
  });
});

describe('the last exchanges', () => {
  it('should keep the last owner messages and the reply that ended each turn', () => {
    // Arrange
    const events: TranscriptEvent[] = [
      assistant('A greeting before anyone spoke.'),
      user('one'),
      assistant('reply one'),
      user('two'),
      assistant('narration'),
      { harness: 'claude', role: 'tool', kind: 'message', text: 'tool output' },
      assistant('   '),
      assistant('reply two'),
      user('three'),
      user('[Request interrupted by user]'),
      assistant('reply three'),
    ];

    // Act & Assert
    should(recentExchanges(events, new Map(), 2)).deepEqual([
      { role: 'user', text: 'two' },
      { role: 'assistant', text: 'reply two' },
      { role: 'user', text: 'three' },
      { role: 'assistant', text: 'reply three' },
    ]);
    should(recentExchanges(events, new Map(), 0)).deepEqual([]);
    should(recentExchanges([assistant('only a reply')])).deepEqual([{ role: 'assistant', text: 'only a reply' }]);
    should(recentExchanges(events)).have.length(7);
  });

  it('should hand each message to the line maker as written, whole, before any fold or cut', () => {
    // Arrange
    const long = `${'a'.repeat(300)}\nsecond line`;
    const seen: string[] = [];

    // Act
    const exchanges = recentExchanges([user(long), assistant('one\n\ntwo')], new Map(), 2, (text, max) => {
      seen.push(text);
      return `${max}:${text.length}`;
    });

    // Assert
    should(seen).deepEqual([long, 'one\n\ntwo']);
    should(exchanges).deepEqual([
      { role: 'user', text: `${CONVERSATION_EXCHANGE_TEXT_MAX}:${long.length}` },
      { role: 'assistant', text: `${CONVERSATION_EXCHANGE_TEXT_MAX}:8` },
    ]);
  });

  it('should leave out a message nothing is left of', () => {
    // Act & Assert
    should(
      recentExchanges([user('one'), assistant('reply')], new Map(), 1, text => (text === 'one' ? undefined : text)),
    ).deepEqual([{ role: 'assistant', text: 'reply' }]);
  });

  it('should cut a long message and mark the cut', () => {
    // Arrange
    const long = 'word '.repeat(600);

    // Act
    const [message] = recentExchanges([user(long)]);

    // Assert
    should(message?.text.length).be.belowOrEqual(CONVERSATION_EXCHANGE_TEXT_MAX);
    should(message?.text.endsWith('…')).be.true();
    should(truncateText('short', 10)).equal('short');
    should(truncateText('abcdefghij', 5)).equal('abcd…');
  });
});

describe('a title generated from a wrapper', () => {
  const documents = new Map([[COORDINATOR_TURN, COORDINATOR_DOCUMENT]]);

  it('should compare titles on lower-case words, dropping short words and a plural s', () => {
    // Act & Assert
    should(titleWords('Turn-001.md instructions for a Ferretry file')).deepEqual([
      'turn',
      '001',
      'instruction',
      'for',
      'ferretry',
      'file',
    ]);
    should(titleWords('')).deepEqual([]);
  });

  it('should collect the words only a pointer, its path and its document’s contract used', () => {
    // Act
    const words = wrapperOnlyWords(
      [user(pointer(COORDINATOR_TURN)), user('Fix the cart'), assistant('turn')],
      documents,
    );

    // Assert
    should([...words]).containDeep([
      'read',
      'file',
      'coordinator',
      'turn',
      '001',
      'instruction',
      'automode',
      'contract',
    ]);
    should(words.has('fix')).be.false();
    should(words.has('flaky')).be.false();
    should(wrapperOnlyWords([user('Fix the turn instructions file')]).size).equal(0);
  });

  it('should count an unread pointer and a harness block as wrappers too', () => {
    // Act
    const words = wrapperOnlyWords([
      user(pointer(FERRETRY_TURN)),
      user('# AGENTS.md instructions for /work/api\n\n<INSTRUCTIONS>\n- Use direnv\n</INSTRUCTIONS>'),
      user('Ship it'),
    ]);

    // Assert
    should([...words]).containDeep(['ferretry', 'session', 'turn', '001', 'agent', 'direnv']);
    should(words.has('ship')).be.false();
  });

  it('should call a title the wrapper’s only when most of its words are the wrapper’s', () => {
    // Arrange
    const words = wrapperOnlyWords([user(pointer(FERRETRY_TURN)), user('Fix the flaky upload test')]);

    // Act & Assert
    should(isWrapperTitle('Ferretry session turn-001 file', words)).be.true();
    should(isWrapperTitle('Turn-001.md instructions', words)).be.true();
    should(isWrapperTitle('Flaky upload test fix', words)).be.false();
    should(isWrapperTitle('Upload test: turn file', words)).be.false();
    should(isWrapperTitle('Ferretry session turn-001 file', new Set())).be.false();
    should(isWrapperTitle('', words)).be.false();
  });
});

describe('a harness’s injected blocks', () => {
  it('should drop Codex’s AGENTS.md and environment blocks and Claude Code’s command wrappers, closed ones only', () => {
    // Act & Assert
    should(
      withoutDeliveryWrappers(
        '# AGENTS.md instructions for /work/api\n\n<INSTRUCTIONS>\n- Use direnv\n</INSTRUCTIONS>\n\n<environment_context>\n  <cwd>/work/api</cwd>\n</environment_context>\n\nAdd retries',
      ),
    ).equal('Add retries');
    should(spokenText('<user_instructions>\nBe terse.\n</user_instructions>')).be.undefined();
    should(
      spokenText(
        '<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args></command-args>',
      ),
    ).be.undefined();
    should(spokenText('<local-command-stdout>Set model to Opus</local-command-stdout>')).be.undefined();
    should(spokenText('# AGENTS.md instructions for my repo: what should they say?')).equal(
      '# AGENTS.md instructions for my repo: what should they say?',
    );
  });
});

describe('the first thing the owner said, in full (r11 S11 CI coverage)', () => {
  it('should be the first message that said something, with its line breaks, cut to the limit', () => {
    // Act & Assert
    should(
      firstSpokenBrief([assistant('Hi'), user('[Request interrupted by user]'), user('Fix\r\nthe cart')], 100),
    ).equal('Fix\nthe cart');
    should(firstSpokenBrief([user('Fix the cart please')], 7)).equal('Fix the');
    // A note of Ferretry's own is nobody's first words, also where it is handed over together with a person's.
    const note = '[ferretry] The owner allowed your ask: Loops is turned on.';
    should(firstSpokenBrief([user(note), user('Fix the cart')], 100)).equal('Fix the cart');
    should(firstSpokenBrief([user(`${note}\n\nFix the cart\n\nThen the shed`)], 100)).equal(
      'Fix the cart\n\nThen the shed',
    );
    should(firstSpokenBrief([user(note)], 100)).be.undefined();
  });

  it('should be nothing when no message said anything', () => {
    // Act & Assert
    should(firstSpokenBrief([], 100)).be.undefined();
    should(
      firstSpokenBrief([assistant('On it.'), user('<system-reminder>only this</system-reminder>'), user('  ')], 100),
    ).be.undefined();
  });
});

describe('voice markers in a list or preview', () => {
  it('should say a spoken turn as its words, a cut note as nothing, and the entry message not at all', () => {
    should(spokenText('(voice) check the logs')).equal('check the logs');
    should(spokenText('[cut after: "two files"] (voice) use the other one')).equal('use the other one');
    should(spokenText('(voice mode on) Speak a short reply first. I am not looking at the screen.')).be.undefined();
    should(spokenText('(voice mail) call me')).equal('(voice mail) call me');
  });
});
