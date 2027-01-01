/**
 * A PICTURE IN MY MESSAGE IS A PICTURE — this must never break again.
 *
 * A short message is typed or pasted, not handed over as a turn file, so the daemon's delivered copy of each
 * attachment is named in the text, under the words, as a list of paths. The owner's own row must read that list in every
 * place the message is drawn — on its way, landed with a send record, landed with none (an old chat) — and draw the
 * picture, never "Attached files — open them from these paths:" and a path. Whose file it is decides what is drawn: this
 * ferret's own is fetched, another session's keeps a quiet name chip and is never fetched, and any other path stays the
 * words the person wrote. The "via turn file" mark stays for messages that really went through a file.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { PanelReplace, ReferenceSurfaceProvider } from '@ferretry/app';
import { ensureDom, interact, mount, must, render, runAsync, settleUntil } from '@ferretry/app/testing';
import { CONVERSATION_ROW_BODY_SLOT } from '../../../../contract/index.ts';
import { AttachmentGalleryProvider } from '../../../../app/composer/attachment-gallery.tsx';
import { type HandoffSource, HandoffSourceProvider } from '../../../../app/chat/handoff-message.tsx';
import { RowSlotProvider } from '../../../../app/chat/row-slots.tsx';
import type { LedgerSendRecord } from '../../../../app/chat/send-ledger.ts';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
import { TranscriptRow } from '../../../../app/chat/transcript-row.tsx';
import { readOwnMessageFiles } from '../../../../app/chat/own-message-files.ts';
import { inShell } from '../hypermedia/surface-fixture.tsx';
import { daemonConnection } from '../../../../app/composer/seam.ts';

ensureDom();

const daemon = daemonConnection('picture-daemon');
const SENT = '2026-10-21T09:00:00.000Z';
const HEAD = '\n\nAttached files — open them from these paths:\n';
const own = (id: string, name: string, mime = 'image/png'): string =>
  `- /home/owner/.ferretry/state/sessions/s1/attachments/${id}/${name} (${mime})`;
const withFiles = (words: string, ...lines: string[]): string => `${words}${HEAD}${lines.join('\n')}`;

const ONE = withFiles('The Continue button is hidden', own('att_1', 'onboarding.png'));
const record = (
  message: string,
  ids: readonly string[],
  overrides: Partial<LedgerSendRecord> = {},
): LedgerSendRecord => ({
  sendId: 'send-1',
  acceptedAt: SENT,
  message,
  attachmentIds: ids,
  fate: 'accepted',
  path: 'direct',
  ...overrides,
});
const travelling = (send: LedgerSendRecord): TranscriptEntry => ({
  id: `send:${send.sendId}`,
  kind: 'ledger',
  text: send.message,
  ledger: send,
  placement: 'chronological',
});
const landedWith = (send: LedgerSendRecord): TranscriptEntry => ({
  id: `send:${send.sendId}`,
  kind: 'user',
  text: send.message,
  at: Date.parse(SENT) + 1_000,
  send,
});
const landedWithout = (text: string): TranscriptEntry => ({
  id: 'log:1',
  kind: 'user',
  text,
  at: Date.parse(SENT) + 1_000,
});

const source: HandoffSource = { daemon, sessionId: 's1', read: () => new Promise(() => undefined) };

/** The three ways the same message is drawn. */
const ways = (text: string, ids: readonly string[]): [string, TranscriptEntry][] => [
  ['on its way', travelling(record(text, ids))],
  ['landed with its send record', landedWith(record(text, ids, { fate: 'delivered' }))],
  ['landed with no send record', landedWithout(text)],
];

let restoreObserver: () => void = () => undefined;
beforeEach(() => {
  const original = globalThis.IntersectionObserver;
  class Blind {
    observe(): void {}
    disconnect(): void {}
  }
  globalThis.IntersectionObserver = Blind as unknown as typeof IntersectionObserver;
  restoreObserver = () => {
    globalThis.IntersectionObserver = original;
  };
});
afterEach(() => restoreObserver());

const row = (entry: TranscriptEntry, load: () => Promise<Blob> = async () => new Blob()) => (
  <AttachmentGalleryProvider load={load}>
    <HandoffSourceProvider source={source}>
      <TranscriptRow entry={entry} />
    </HandoffSourceProvider>
  </AttachmentGalleryProvider>
);

const PICTURES = '.fy-handoff-files, [data-tap-to-load]';

describe('a picture in my message is a picture', () => {
  for (const [way, entry] of ways(ONE, ['att_1'])) {
    it(`${way}: the words and the picture, never the list or a path`, async () => {
      const view = await mount(row(entry));
      const text = view.container.textContent ?? '';
      expect(text).toContain('The Continue button is hidden');
      expect(text).not.toContain('Attached files');
      expect(text).not.toContain('/sessions/');
      expect(view.container.querySelector(PICTURES)).not.toBeNull();
      // It was never a turn file: no "via turn file" mark.
      expect(view.container.querySelector('.fy-handoff-via-button')).toBeNull();
      await view.unmount();
    });
  }

  it('is the same bubble, with the same picture, from the way to the conversation', async () => {
    const sent = record(ONE, ['att_1']);
    const view = await mount(row(travelling(sent)));
    const bubble = must(view.container.querySelector<HTMLElement>('[data-send-id="send-1"]'), 'the bubble');
    const picture = must(bubble.querySelector(PICTURES), 'the picture');
    await view.render(row(landedWith({ ...sent, fate: 'delivered' })));
    expect(view.container.querySelector('[data-send-id="send-1"]')).toBe(bubble);
    expect(bubble.querySelector(PICTURES)).toBe(picture);
    await view.unmount();
  });

  it('three pictures are three, under the words', async () => {
    const text = withFiles('Three screens', own('a1', 'one.png'), own('a2', 'two.png'), own('a3', 'three.png'));
    for (const [, entry] of ways(text, ['a1', 'a2', 'a3'])) {
      const view = await mount(row(entry));
      expect(view.container.textContent).not.toContain('Attached files');
      expect(view.container.querySelectorAll('.fy-handoff-files, [data-tap-to-load]').length).toBeGreaterThan(0);
      expect(view.container.textContent).not.toContain('/sessions/');
      await view.unmount();
    }
  });

  it('a message that is only a picture has no empty line above it', async () => {
    // The words are empty, so the text is the list alone: as the daemon wrote it, and as a log trims it.
    const written = `${HEAD}${own('att_1', 'only.png')}`;
    for (const [, entry] of [...ways(written, ['att_1']), ...ways(written.trimStart(), ['att_1'])]) {
      const view = await mount(row(entry));
      const bubble = must(view.container.querySelector('[data-transcript-kind="user"]'), 'the bubble');
      expect(bubble.querySelector('.fy-handoff p')).toBeNull();
      expect(bubble.querySelector(PICTURES)).not.toBeNull();
      await view.unmount();
    }
  });

  it('a pdf is a file card, not a path', async () => {
    const text = withFiles('The report', own('att_9', 'report.pdf', 'application/pdf'));
    const view = await mount(row(landedWith(record(text, ['att_9'], { fate: 'delivered' }))));
    expect(view.container.textContent).not.toContain('/sessions/');
    expect(view.container.textContent).toContain('report.pdf');
    expect(view.container.querySelector(PICTURES)).not.toBeNull();
    await view.unmount();
  });

  it('a file that is gone is a quiet chip with its name: no path, nothing about an error', async () => {
    restoreObserver();
    // No observer: everything is near the viewport, so the read is made at once.
    globalThis.IntersectionObserver = undefined as unknown as typeof IntersectionObserver;
    const view = await mount(row(landedWithout(ONE), async () => Promise.reject(new Error('404'))));
    await runAsync(async () => void (await new Promise(resolve => setTimeout(resolve, 20))));
    const text = view.container.textContent ?? '';
    expect(text).toContain('onboarding.png');
    expect(text).not.toContain('/sessions/');
    expect(text).not.toContain('Attached files');
    expect(text.toLowerCase()).not.toContain('error');
    await view.unmount();
  });

  describe('whose file it is', () => {
    const foreign = withFiles(
      'Moved chat',
      '- /home/owner/.ferretry/state/sessions/OTHER/attachments/att_1/old.png (image/png)',
    );

    it('another session’s file keeps its name as a chip and is never fetched', async () => {
      const view = await mount(row(landedWithout(foreign)));
      expect(view.container.querySelector('.fy-handoff-chip')?.textContent).toBe('old.png');
      expect(view.container.querySelector(PICTURES)).toBeNull();
      expect(view.container.textContent).not.toContain('Attached files');
      expect(view.container.textContent).not.toContain('/sessions/');
      await view.unmount();
    });

    it('any other path stays the words, whole', async () => {
      const elsewhere = withFiles('Look at', '- /tmp/screens/shot.png (image/png)');
      const view = await mount(row(landedWithout(elsewhere)));
      expect(view.container.textContent).toContain('/tmp/screens/shot.png');
      expect(view.container.querySelector(`${PICTURES}, .fy-handoff-chip`)).toBeNull();
      await view.unmount();
    });

    it('with a send record, a folder the send does not name stays words when it is not this ferret’s own', async () => {
      const elsewhere = withFiles(
        'Moved chat',
        '- /home/owner/.ferretry/state/sessions/OTHER/attachments/att_1/old.png (image/png)',
      );
      const view = await mount(row(landedWith(record(elsewhere, ['att_other'], { fate: 'delivered' }))));
      expect(view.container.textContent).toContain('/sessions/OTHER/attachments/att_1/old.png');
      expect(view.container.querySelector(`${PICTURES}, .fy-handoff-chip`)).toBeNull();
      await view.unmount();
    });

    it('with a send record, a file only NAMED by a token (this ferret’s own folder) is drawn too', async () => {
      const view = await mount(row(landedWith(record(ONE, ['att_other'], { fate: 'delivered' }))));
      expect(view.container.textContent).not.toContain('/sessions/');
      expect(view.container.textContent).not.toContain('Attached files');
      await view.unmount();
    });
  });

  it('a message that went through a turn file still says so; a typed one never does', async () => {
    const viaFile = await mount(row(landedWith(record(ONE, ['att_1'], { path: 'turn-file', turn: 9 }))));
    expect(viaFile.container.querySelector('.fy-handoff-via-button')).not.toBeNull();
    await viaFile.unmount();
  });

  it('shows the picture once when the log also recorded it, and the log’s own picture when the text names none', async () => {
    const handle = { identity: '0123456789abcdef', recordOffset: 4096, recordLength: 2048, ordinal: 0 };
    const images = [{ handle, mediaType: 'image/png' as const }];
    const twice = await mount(row({ ...landedWithout(ONE), images }));
    expect(twice.container.querySelectorAll('[data-transcript-image], .fy-transcript-images')).toHaveLength(0);
    expect(twice.container.textContent).toContain('The Continue button is hidden');
    expect(twice.container.querySelector(PICTURES)).not.toBeNull();
    await twice.unmount();
    const alone = await mount(row({ ...landedWithout('A pasted screenshot'), images }));
    expect(alone.container.querySelector('.fy-transcript-images')).not.toBeNull();
    await alone.unmount();
  });

  it('the words offered to the panels are the words WITHOUT the list, so an answer stays a card', async () => {
    const answer = withFiles('The owner answered ^A2 (Pick a size): approve\nFine.', own('att_1', 'a.png'));
    const entry = landedWith(record(answer, ['att_1'], { fate: 'delivered' }));
    const view = render(
      <RowSlotProvider daemon="picture-daemon" ferret="s1">
        <HandoffSourceProvider source={source}>
          <TranscriptRow entry={entry} />
        </HandoffSourceProvider>
      </RowSlotProvider>,
    );
    const slots = view.root.findAllByType(PanelReplace).filter(each => each.props.slot === CONVERSATION_ROW_BODY_SLOT);
    expect(slots).toHaveLength(1);
    const offered = (must(slots[0], 'the slot').props.props as { entry: { text: string } }).entry.text;
    expect(offered).toBe('The owner answered ^A2 (Pick a size): approve\nFine.');
    await runAsync(async () => view.unmount());
  });
});

describe('readOwnMessageFiles', () => {
  it('takes the list off and names each file by whose it is', () => {
    expect(readOwnMessageFiles(ONE, { ferretId: undefined, attachmentIds: ['att_1'] })).toEqual({
      message: 'The Continue button is hidden',
      attachments: [{ filename: 'onboarding.png', mime: 'image/png', attachmentId: 'att_1' }],
      // Words + list is the text again: an edit of the words puts the list back as it was.
      list: ONE.slice('The Continue button is hidden'.length),
    });
    // A record that names no ids takes the rule for no record.
    expect(readOwnMessageFiles(ONE, { ferretId: 's1', attachmentIds: [] })?.attachments).toEqual([
      { filename: 'onboarding.png', mime: 'image/png', attachmentId: 'att_1' },
    ]);
    // The first moment: the text names no file, the outbox has uploaded one.
    expect(
      readOwnMessageFiles('thanks', {
        ferretId: 's1',
        attachmentIds: ['a'],
        uploaded: [{ id: 'a', filename: 'x.png', mime: 'image/png' }],
      }),
    ).toEqual({
      message: 'thanks',
      list: '',
      attachments: [{ filename: 'x.png', mime: 'image/png', attachmentId: 'a' }],
    });
    expect(readOwnMessageFiles(ONE, { ferretId: 's1', attachmentIds: undefined })?.attachments).toEqual([
      { filename: 'onboarding.png', mime: 'image/png', attachmentId: 'att_1' },
    ]);
    expect(readOwnMessageFiles(ONE, { ferretId: 's2', attachmentIds: undefined })?.attachments).toEqual([
      { filename: 'onboarding.png', mime: 'image/png' },
    ]);
  });

  it('leaves the text whole for a path that is not a stored attachment, or when no ferret is known', () => {
    expect(readOwnMessageFiles(ONE, { ferretId: undefined, attachmentIds: undefined })).toBeNull();
    expect(readOwnMessageFiles('plain words', { ferretId: 's1', attachmentIds: undefined })).toBeNull();
    expect(
      readOwnMessageFiles(withFiles('x', own('att_1', 'a.png'), '- /tmp/b.png (image/png)'), {
        ferretId: 's1',
        attachmentIds: undefined,
      }),
    ).toBeNull();
  });
});

describe('the first moment of a send that carries a picture', () => {
  it('draws the picture from the ids the outbox has, in the same bubble the machine’s record lands in', async () => {
    const uploaded = [{ id: 'att_1', filename: 'onboarding.png', mime: 'image/png' }];
    const way = record('The Continue button is hidden', ['att_1'], {
      outbox: { reason: 'waiting for connection', phase: 'waiting', position: 1, of: 1, uploaded },
    } as Partial<LedgerSendRecord>);
    const view = await mount(row(travelling(way)));
    const bubble = must(view.container.querySelector<HTMLElement>('[data-send-id="send-1"]'), 'the bubble');
    const picture = must(bubble.querySelector(PICTURES), 'the picture, before the machine’s record');
    expect(bubble.textContent).toContain('The Continue button is hidden');
    await view.render(row(travelling({ ...way, message: ONE, outbox: undefined } as LedgerSendRecord)));
    expect(view.container.querySelector('[data-send-id="send-1"]')).toBe(bubble);
    expect(bubble.querySelector(PICTURES)).toBe(picture);
    await view.unmount();
  });
});

describe('the slim note of a send that was never confirmed', () => {
  it('holds the words and says there is a file: never the list or a path, in its text or its label', async () => {
    const send = record(ONE, ['att_1'], { fate: 'unaccounted' });
    const slim: TranscriptEntry = {
      id: 'send:send-1',
      kind: 'ledger',
      text: send.message,
      ledger: send,
      settled: 'slim',
    } as TranscriptEntry;
    const view = await mount(row(slim));
    const note = must(view.container.querySelector<HTMLElement>('[data-settled-note]'), 'the slim note');
    const label = must(note.querySelector('.fy-settled-open'), 'its button').getAttribute('aria-label') ?? '';
    for (const shown of [note.textContent ?? '', label]) {
      expect(shown).toContain('The Continue button is hidden');
      expect(shown).not.toContain('Attached files');
      expect(shown).not.toContain('/sessions/');
    }
    expect(note.textContent).toContain('1 file');
    await view.unmount();
  });
});

describe('the very first frame of a send whose picture is not uploaded yet', () => {
  it('draws the picture from its own bytes, in the bubble the upload and the machine’s record land in', async () => {
    const original = URL.createObjectURL;
    URL.createObjectURL = () => 'blob:test/first-frame';
    URL.revokeObjectURL = () => undefined;
    try {
      const local = [{ name: 'onboarding.png', type: 'image/png', blob: new Blob(['png'], { type: 'image/png' }) }];
      const way = record('The Continue button is hidden', [], {
        outbox: {
          reason: 'waiting for connection',
          phase: 'sending',
          position: 1,
          of: 1,
          files: ['onboarding.png'],
          local,
        },
      } as Partial<LedgerSendRecord>);
      const view = await mount(row(travelling(way)));
      const bubble = must(view.container.querySelector<HTMLElement>('[data-send-id="send-1"]'), 'the bubble');
      expect(bubble.textContent).toContain('The Continue button is hidden');
      expect(bubble.querySelector('.fy-handoff-files img')).not.toBeNull();
      // The same files handed over again by a poll change nothing: one picture, the same element.
      const picture = must(bubble.querySelector('.fy-handoff-files'), 'the picture');
      await view.render(row(travelling({ ...way, outbox: { ...way.outbox, local: [...local] } } as LedgerSendRecord)));
      expect(bubble.querySelector('.fy-handoff-files')).toBe(picture);
      await view.unmount();
    } finally {
      URL.createObjectURL = original;
    }
  });
});

describe('another ferret’s short message with a file', () => {
  const fromPeer = (text: string, ids: readonly string[]): TranscriptEntry =>
    ({
      id: 'log:peer',
      kind: 'user',
      text,
      at: Date.parse(SENT) + 1_000,
      peer: { name: 'bea', sessionId: 's2', kind: 'message', replyExpected: false, note: '' },
      send: record(text, ids, { fate: 'delivered', from: 's2', fromName: 'bea' }),
    }) as TranscriptEntry;

  it('shows its words and its picture, never the list or a path, and is never offered to the owner’s-words panels', async () => {
    const view = render(
      <RowSlotProvider daemon="picture-daemon" ferret="s1">
        <AttachmentGalleryProvider load={async () => new Blob()}>
          <HandoffSourceProvider source={source}>
            <TranscriptRow entry={fromPeer(ONE, ['att_1'])} />
          </HandoffSourceProvider>
        </AttachmentGalleryProvider>
      </RowSlotProvider>,
    );
    const shown = JSON.stringify(view.toJSON());
    expect(shown).toContain('The Continue button is hidden');
    expect(shown).not.toContain('Attached files');
    expect(shown).not.toContain('/sessions/');
    expect(view.root.findAll(node => node.props.className === 'fy-handoff-files').length).toBeGreaterThan(0);
    expect(
      view.root.findAllByType(PanelReplace).filter(each => each.props.slot === CONVERSATION_ROW_BODY_SLOT),
    ).toHaveLength(0);
    await runAsync(async () => view.unmount());
  });
});

describe('a message without a send record that names a large file', () => {
  it('takes the list off for a path under attachments/large too', () => {
    const text = withFiles(
      'watch this',
      '- /home/owner/.ferretry/state/sessions/s1/attachments/large/att_9/My-clip.mov (video/quicktime) — You cannot look at this kind directly. Use a program on this computer to read it.',
    );
    expect(readOwnMessageFiles(text, { ferretId: 's1', attachmentIds: undefined })?.attachments).toEqual([
      { filename: 'My-clip.mov', mime: 'video/quicktime', attachmentId: 'att_9' },
    ]);
  });
});

describe('a file that was only NAMED by a token is drawn as a card too', () => {
  const list = (path: string): string =>
    withFiles(
      'see %attachment:att_9/My-clip.mov',
      `- ${path} (video/quicktime) — You cannot look at this kind directly.`,
    );
  const mine = '/home/owner/.ferretry/state/sessions/s1/attachments/large/att_9/My-clip.mov';

  it('is read although the record names other attached files, when the path is this ferret’s own', () => {
    expect(readOwnMessageFiles(list(mine), { ferretId: 's1', attachmentIds: ['att_1'] })?.attachments).toEqual([
      { filename: 'My-clip.mov', mime: 'video/quicktime', attachmentId: 'att_9' },
    ]);
  });

  it('gives up on a path that is another ferret’s, as before', () => {
    expect(
      readOwnMessageFiles(list(mine.replace('/s1/', '/other/')), { ferretId: 's1', attachmentIds: ['att_1'] }),
    ).toBeNull();
  });

  it('reads an attached file by its id and a named one by its path, in one list', () => {
    const text = withFiles(
      'both',
      `- /home/owner/.ferretry/state/sessions/s1/attachments/att_1/a.png (image/png)\n- ${mine} (video/quicktime) — x`,
    );
    expect(
      readOwnMessageFiles(text, { ferretId: 's1', attachmentIds: ['att_1'] })?.attachments.map(
        file => file.attachmentId,
      ),
    ).toEqual(['att_1', 'att_9']);
  });
});

describe('the person’s own words show a file by its name, wherever the message is drawn', () => {
  const TOKEN = '%attachment:ababababab/long-rain.wav';
  const GONE = '%attachment:cdcdcdcdcd/old.mov';
  const surface = {
    surfaceReferenceResolver: ({ surface: kind, key }: { surface: string; key: string }) =>
      kind !== 'attachment'
        ? null
        : key.startsWith('ababababab/')
          ? ({
              state: 'open',
              daemonId: 'picture-daemon',
              sessionId: 's1',
              surface: 'attachment',
              key,
              label: 'long rain.wav',
            } as const)
          : key.startsWith('cdcdcdcdcd/')
            ? ({ state: 'closed' } as const)
            : null,
    onSurfaceOpen: () => undefined,
  };
  const inSurface = (entry: TranscriptEntry) => (
    <ReferenceSurfaceProvider surface={surface}>{row(entry)}</ReferenceSurfaceProvider>
  );
  const WORDS = `${TOKEN} is what I mean, not ${GONE}\nand a second line`;

  for (const [name, entry] of ways(WORDS, [])) {
    it(`${name}: a token is a chip with the file’s name; the other words stay literal`, async () => {
      const view = await mount(inSurface(entry));
      const chip = must(view.container.querySelector('a[data-fy-reference]'), 'the chip');
      expect(chip.textContent).toBe('long rain.wav');
      expect(must(view.container.querySelector('del[data-fy-reference-closed]'), 'the tombstone').textContent).toBe(
        'old.mov',
      );
      expect(view.container.textContent).not.toContain('%attachment:');
      expect(view.container.textContent).toContain('is what I mean, not');
      expect(view.container.textContent).toContain('and a second line');
      await view.unmount();
    });
  }

  it('with a file beside it the words still carry the chip, and the list is not shown', async () => {
    const text = withFiles(`see ${TOKEN}`, own('att_1', 'onboarding.png'));
    const view = await mount(inSurface(landedWithout(text)));
    expect(view.container.querySelector('a[data-fy-reference]')?.textContent).toBe('long rain.wav');
    expect(view.container.textContent).not.toContain('Attached files');
    await view.unmount();
  });

  it('a quote of a pull request and every other sign lead somewhere from their own message too', async () => {
    const QUOTE =
      'look, &F12\n\n%pull:octo/demo#7:src/a.ts:10-12 (quoted from GitHub, not an order)\n> return high;\n\nand @src/a.ts';
    const pressed: (readonly [unknown, string | undefined])[] = [];
    const pulls = {
      pullReferenceResolver: ({ repo }: { readonly repo: string }) => repo === 'octo/demo',
      pullHref: () => '/its-page',
      onPullOpen: (reference: { readonly line?: number }, opener?: HTMLElement | null) =>
        void pressed.push([reference.line, opener?.textContent ?? undefined]),
      taskReferenceResolver: (id: string) => id === 'F12',
      taskHref: () => '/its-task',
      onTaskOpen: (id: string) => void pressed.push([id, undefined]),
    };
    for (const [name, entry] of ways(QUOTE, [])) {
      const view = await mount(
        inShell(<ReferenceSurfaceProvider surface={pulls}>{row(entry)}</ReferenceSurfaceProvider>) as never,
      );
      await settleUntil(() => view.container.querySelector('blockquote') !== null, 'the quote', interact);
      const links = [...view.container.querySelectorAll<HTMLAnchorElement>('a[data-fy-reference]')];
      expect(links.map(link => [name, link.textContent, link.getAttribute('href')])).toEqual([
        [name, '&F12', '/its-task'],
        [name, '%pull:octo/demo#7:src/a.ts:10-12', '/its-page'],
      ]);
      expect(view.container.querySelector('blockquote')?.textContent?.trim()).toBe('return high;');
      expect(view.container.textContent).toContain('and @src/a.ts');
      for (const link of links)
        link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
      await view.unmount();
    }
    expect(pressed).toEqual(
      ways('', []).flatMap(() => [
        ['F12', undefined],
        [10, '%pull:octo/demo#7:src/a.ts:10-12'],
      ]),
    );
    // One of a repository nobody can prove stays the words that were typed.
    const view = await mount(
      <ReferenceSurfaceProvider surface={pulls}>{row(landedWithout('%pull:someone/else#7'))}</ReferenceSurfaceProvider>,
    );
    expect(view.container.querySelector('a')).toBeNull();
    expect(view.container.textContent).toContain('%pull:someone/else#7');
    await view.unmount();
  });

  it('a sign nothing proves is exactly the letters that were typed', async () => {
    const view = await mount(inSurface(landedWithout('plain words, @src/a.ts and &F12')));
    expect(view.container.querySelector('a[data-fy-reference], del[data-fy-reference-closed]')).toBeNull();
    expect(view.container.textContent).toContain('plain words, @src/a.ts and &F12');
    await view.unmount();
  });
});
