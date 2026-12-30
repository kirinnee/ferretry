import { describe, it } from 'bun:test';
import {
  assignedTaskDocument,
  messageWithAttachments,
  OPENING_ATTACHMENTS_HEADING,
  OPENING_ATTACHMENTS_LEAD_HEAD,
  OPENING_ATTACHMENTS_LEAD_TAIL,
  openingFileLine,
  parseMessageAttachments,
} from '../../../contract/index.ts';
import should from 'should';
import { handoffFolders, handoffReadArguments, handoffView } from '../../../contract/index.ts';

const context = {
  reminder: 'Keep the protocol.',
  attachments: [
    {
      path: '/state/attachments/d/s1/att_1/shot.png',
      attachmentId: 'att_1',
      filename: 'shot.png',
      mime: 'image/png',
    },
  ],
};

describe('a hand-off read back', () => {
  it('should carry who Ferretry wrote it as, when it says, and nothing when it does not', () => {
    const by = { kind: 'ferretry', feature: 'Warden' } as const;

    should(handoffView('turn-009', 'Carry on\n', context, by).by).deepEqual(by);
    should(handoffView('turn-009', 'Carry on\n', context)).not.have.property('by');
  });

  it("should give the person's words and fetchable ids for this session's own attachments", () => {
    const document = `${messageWithAttachments('look at this', [
      { path: '/state/attachments/d/s1/att_1/shot.png', mime: 'image/png' },
      { path: '/state/attachments/d/s2/att_9/other.pdf', mime: 'application/pdf' },
    ])}\n`;

    should(handoffView('turn-008', document, context)).deepEqual({
      name: 'turn-008',
      message: 'look at this',
      attachments: [
        { attachmentId: 'att_1', filename: 'shot.png', mime: 'image/png' },
        // Another session's copy keeps its name and type, and gets no id the app could fetch with.
        { filename: 'other.pdf', mime: 'application/pdf' },
      ],
    });
  });

  it('should read a first turn and a revived turn as what was asked', () => {
    should(handoffView('turn-001', assignedTaskDocument('Build it'), context).message).equal('Build it');
    should(handoffView('turn-004', 'Carry on\n\nKeep the protocol.\n', context)).deepEqual({
      name: 'turn-004',
      message: 'Carry on',
      attachments: [],
    });
  });
});

describe('reading what an agent was sent', () => {
  const folders = handoffFolders('/fy/state/sessions/s1', '/fy/state/attachments/d/s1');

  it("should name exactly the session's own hand-off folders", () => {
    should(folders).deepEqual([
      '/fy/state/sessions/s1/turns',
      '/fy/state/sessions/s1/channel',
      '/fy/state/sessions/s1/attachments',
      '/fy/state/attachments/d/s1',
    ]);
  });

  it('should join with one slash whatever slashes the folder ends in, and leave a path otherwise as it was given', () => {
    should(handoffFolders('/fy/state/sessions/s1//', '/fy/state/attachments/d/s1/')).deepEqual([
      '/fy/state/sessions/s1/turns',
      '/fy/state/sessions/s1/channel',
      '/fy/state/sessions/s1/attachments',
      '/fy/state/attachments/d/s1/',
    ]);
    // Not node:path: a `..` is not resolved. Callers pass clean paths, so this is pinned, not relied on.
    should(handoffFolders('/fy/state/sessions/../s1', '/x')[0]).equal('/fy/state/sessions/../s1/turns');
  });

  it('should let Claude read them without asking, and grant no folder or write beyond them', () => {
    should(handoffReadArguments('claude-code', folders)).deepEqual([
      '--allowedTools=Read(//fy/state/sessions/s1/turns/**)',
      '--allowedTools=Read(//fy/state/sessions/s1/channel/**)',
      '--allowedTools=Read(//fy/state/sessions/s1/attachments/**)',
      '--allowedTools=Read(//fy/state/attachments/d/s1/**)',
    ]);
  });

  it('should add nothing for Codex, whose sandbox already reads anywhere', () => {
    should(handoffReadArguments('codex', folders)).deepEqual([]);
  });
});

describe('the section a start with files appends to its opening message', () => {
  const stored = {
    filename: 'garden.jpg',
    mime: 'image/jpeg',
    bytes: 2048,
    file: '/state/sessions/s1/attachments/garden.jpg',
  };
  const section = (lines: readonly string[]): string =>
    [
      '',
      OPENING_ATTACHMENTS_HEADING,
      '',
      `${OPENING_ATTACHMENTS_LEAD_HEAD}one file${OPENING_ATTACHMENTS_LEAD_TAIL}`,
      '',
      ...lines,
      '',
    ].join('\n');

  it("should give the person's words and the file it names, so the first message shows the picture and not the folder", () => {
    const document = assignedTaskDocument(`Count the red flowers\n${section([openingFileLine(stored)])}`);

    should(parseMessageAttachments(document.replace('# Assigned task\n\n', ''))).deepEqual({
      message: 'Count the red flowers',
      files: [{ path: stored.file, mime: 'image/jpeg' }],
    });
    should(handoffView('turn-001', document, { reminder: 'x', attachments: [] })).deepEqual({
      name: 'turn-001',
      message: 'Count the red flowers',
      attachments: [{ filename: 'garden.jpg', mime: 'image/jpeg' }],
    });
  });

  it('should write a kind of another shape as unknown, on one line', () => {
    const line = openingFileLine({ ...stored, mime: 'text/plain\nand more words' });
    should(line).equal(`- \`garden.jpg\` — application/octet-stream, 2048 bytes — ${stored.file}`);
  });

  it('should skip a file’s extracted-text line, and leave a text whole when a line has no written shape', () => {
    const lines = [openingFileLine(stored), '  - extracted text: /state/x.txt (10 characters)'];
    should(parseMessageAttachments(`Words\n${section(lines)}`).files).deepEqual([
      { path: stored.file, mime: 'image/jpeg' },
    ]);
    const odd = `Words\n${section([openingFileLine(stored), 'and some other words'])}`;
    should(parseMessageAttachments(odd)).deepEqual({ message: odd, files: [] });
  });
});
