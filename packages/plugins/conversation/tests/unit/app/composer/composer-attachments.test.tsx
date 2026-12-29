/**
 * The composer's pending files: through a mounted Composer (＋, drop, paste, send gating, the ferret change, the status
 * line), then at the hook and the strip.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { AttachmentView } from '../../../../contract/index.ts';
import { attachmentHoldNotice, Composer, type ComposerProps } from '../../../../app/composer/composer.tsx';
import { ComposerAddMenu } from '../../../../app/composer/composer-add-menu.tsx';
import {
  type ComposerAttachmentUploader,
  MAX_CONCURRENT_UPLOADS,
  type RetryWait,
  UPLOAD_ATTEMPTS,
  UPLOAD_RETRY_DELAYS_MS,
  useComposerAttachments,
} from '../../../../app/composer/composer-attachments.ts';
import { PendingAttachmentStrip } from '../../../../app/composer/pending-attachments.tsx';
import { forgetAttachmentShelves, shelfCount, shelfFor } from '../../../../app/composer/attachment-shelf.ts';
import { UPLOAD_CANCEL } from '../../../../app/composer/upload-pieces.ts';
import {
  UPLOAD_CONNECTION_DROPPED_COPY,
  UPLOAD_DEFERRED_COPY,
  UPLOAD_QUEUED_COPY,
} from '../../../../app/composer/attachments.ts';
import { daemonConnection, DaemonCallError } from '../../../../app/composer/seam.ts';
import { DaemonDraftStore, type DraftStorage } from '../../../../app/composer/drafts.ts';
import { writeMdComposePref } from '@ferretry/app';
import { fakeClient } from '../../../support/app/fake-client.ts';
import { withClient } from '../../../support/app/composer-host.tsx';
import { ensureDom, render, run, runAsync, settleUntil } from '@ferretry/app/testing';

ensureDom();

const view = (id: string, file: File): AttachmentView =>
  ({
    id,
    filename: file.name,
    mime: file.type,
    size: file.size,
    sha256: 'a'.repeat(64),
    createdAt: '2026-10-16T00:00:00.000Z',
  }) as unknown as AttachmentView;

const daemon = daemonConnection('attach');

class MemoryStorage implements DraftStorage {
  readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

const png = () => new File([new Uint8Array([1, 2, 3])], 'shot.png', { type: 'image/png' });
const note = () => new File([new Uint8Array([4, 5])], 'note.m4a', { type: 'audio/x-m4a' });

const files = (list: readonly File[]) => ({ types: ['Files'], files: list });

const originalRevoke = URL.revokeObjectURL;
afterEach(() => {
  URL.revokeObjectURL = originalRevoke;
  // The shelves of pending files are module-level (a chat keeps them while it is out of sight): no test leaves one for the next.
  forgetAttachmentShelves();
});

let clicked = 0;
const mountComposer = (props: Partial<ComposerProps> & { upload: ComposerAttachmentUploader }) => {
  clicked = 0;
  const sent: unknown[] = [];
  const { upload, ...rest } = props;
  const composer = render(
    <Composer
      api={{
        send: async (_id: string, request: unknown) => {
          sent.push(request);
          return {} as never;
        },
      }}
      daemon={daemon}
      draftStore={new DaemonDraftStore(new MemoryStorage())}
      ferretId="f1"
      uploadAttachment={upload}
      {...rest}
    />,
    {
      createNodeMock: element =>
        element.type === 'input' && (element.props as { type?: string }).type === 'file'
          ? {
              click: () => {
                clicked += 1;
              },
            }
          : null,
    },
  );
  const form = () => composer.root.findByType('form');
  const strip = () => composer.root.findAllByType(PendingAttachmentStrip)[0];
  const submit = () => composer.root.findByProps({ type: 'submit' });
  return { composer, sent, form, strip, submit };
};

describe('composer attachments', () => {
  // The general composer behaviour is one key arbitration for every editor style; these cases drive it through the
  // Plain textarea. The live editor (Markdown and Rich text) has its own suites.
  beforeEach(() => writeMdComposePref('off'));
  afterEach(() => writeMdComposePref('on'));

  test('＋ opens the picker and a chosen file uploads, previews and rides the send', async () => {
    const uploads: File[] = [];
    const { composer, sent, strip, submit, form } = mountComposer({
      upload: async file => {
        uploads.push(file);
        return view(`att_${uploads.length}`, file);
      },
    });
    // ＋ clicks the hidden file input it owns.
    expect(clicked).toBe(0);
    run(() => composer.root.findByProps({ 'data-composer-attach': '' }).props.onClick());
    // ＋ opens a menu; its Files row is the any-type picker.
    const menus = composer.root.findAllByType(ComposerAddMenu);
    const files = menus[0]?.props.actions.find((entry: { key: string }) => entry.key === 'files');
    run(() => files.onSelect());
    expect(clicked).toBe(1);
    const picker = composer.root.findByProps({ type: 'file', accept: undefined });
    const input = { files: [png()], value: 'C:\\fakepath\\shot.png' };
    run(() => picker.props.onChange({ currentTarget: input }));
    expect(input.value).toBe('');
    await settleUntil(() => strip()?.props.entries[0]?.status === 'ready', 'the upload to finish', runAsync);
    expect(strip()?.props.entries[0]?.objectUrl).toMatch(/^blob:/u);
    expect(submit().props.disabled).toBe(false);
    await runAsync(async () => form().props.onSubmit({ preventDefault() {} }));
    expect(sent).toEqual([{ message: 'See the attached files.', attachmentIds: ['att_1'], now: false }]);
    expect(composer.root.findAllByType(PendingAttachmentStrip)).toHaveLength(0);
    run(() => composer.unmount());
  });

  test('the same picture added again is one chip, its number goes into the words, the box says so, and the note is gone after the send', async () => {
    const { composer, sent, strip, form } = mountComposer({ upload: async file => view('att_same', file) });
    const add = async () => {
      const picker = composer.root.findByProps({ type: 'file', accept: undefined });
      run(() => picker.props.onChange({ currentTarget: { files: [png()], value: '' } }));
      await settleUntil(() => strip() !== undefined, 'the strip', runAsync);
      await runAsync(async () => await new Promise(done => setTimeout(done, 20)));
    };
    await add();
    await add();
    expect(strip()?.props.entries.length).toBe(1);
    expect(composer.root.findAllByProps({ 'data-composer-already': '' }).length).toBeGreaterThan(0);
    await runAsync(async () => form().props.onSubmit({ preventDefault() {} }));
    expect(sent.length).toBe(1);
    // After the send the box is empty again: no note about words that are gone.
    expect(composer.root.findAllByProps({ 'data-composer-already': '' })).toHaveLength(0);
    run(() => composer.unmount());
  });

  test('a drop and a paste add files; text drags and text pastes stay the browser’s', async () => {
    const { composer, strip, form } = mountComposer({ upload: async file => view(`att_${file.name}`, file) });
    let prevented = 0;
    const event = (transfer: unknown) => ({ dataTransfer: transfer, preventDefault: () => (prevented += 1) });
    run(() => form().props.onDragOver(event({ types: ['text/plain'] })));
    run(() => form().props.onDragOver(event(null)));
    expect(form().props['data-composer-dropping']).toBeUndefined();
    run(() => form().props.onDragOver(event(files([note()]))));
    expect(form().props['data-composer-dropping']).toBe('');
    run(() => form().props.onDragLeave());
    expect(form().props['data-composer-dropping']).toBeUndefined();
    run(() => form().props.onDrop(event({ types: ['text/uri-list'], files: [] })));
    run(() => form().props.onDrop(event(files([note()]))));
    const textarea = composer.root.findByType('textarea');
    run(() => textarea.props.onPaste({ clipboardData: { files: [] }, preventDefault: () => (prevented += 1) }));
    run(() => textarea.props.onPaste({ clipboardData: null, preventDefault: () => (prevented += 1) }));
    run(() => textarea.props.onPaste({ clipboardData: { files: [png()] }, preventDefault: () => (prevented += 1) }));
    expect(prevented).toBe(3);
    await settleUntil(() => strip()?.props.entries.length === 2, 'both files', runAsync);
    expect(strip()?.props.entries.map((entry: { file: File }) => entry.file.name)).toEqual([
      'file-1-note.m4a',
      'picture-2-shot.png',
    ]);
    run(() => composer.unmount());
  });

  test('a refused file never travels, a failed upload can be retried, and removing revokes its preview', async () => {
    let fail = true;
    const revoked: string[] = [];
    URL.revokeObjectURL = (url: string) => {
      revoked.push(url);
    };
    const { composer, strip, submit } = mountComposer({
      upload: async file => {
        if (fail) throw new DaemonCallError(413, 'attachment_too_large', 'boom');
        return view('att_ok', file);
      },
    });
    run(() =>
      composer.root.findByType('textarea').props.onPaste({
        clipboardData: { files: [new File([], 'empty.txt', { type: 'text/plain' }), png()] },
        preventDefault() {},
      }),
    );
    expect(strip()?.props.entries[0]).toMatchObject({ status: 'failed', error: 'That file is empty' });
    await settleUntil(() => strip()?.props.entries[1]?.status === 'failed', 'the upload to fail', runAsync);
    expect(strip()?.props.entries[1]?.error).toBe('This file is too big for one request. Send it again.');
    expect(submit().props.disabled).toBe(true);
    fail = false;
    run(() => strip()?.props.onRetry(strip()?.props.entries[1]));
    expect(strip()?.props.entries[1]?.status).toBe('uploading');
    expect(submit().props.disabled).toBe(true);
    await settleUntil(() => strip()?.props.entries[1]?.status === 'ready', 'the retry', runAsync);
    const preview = strip()?.props.entries[1]?.objectUrl as string;
    run(() => strip()?.props.onRemove(strip()?.props.entries[1]));
    expect(revoked).toEqual([preview]);
    run(() => strip()?.props.onRemove(strip()?.props.entries[0]));
    expect(composer.root.findAllByType(PendingAttachmentStrip)).toHaveLength(0);
    run(() => composer.unmount());
  });

  test('a typed message does not leave without a file that is still going up or did not upload', async () => {
    let finish: (() => void) | undefined;
    let outcome: 'fail' | 'ok' = 'fail';
    const { composer, sent, strip, submit, form } = mountComposer({
      upload: file =>
        new Promise((resolve, reject) => {
          // A refusal, not a drop: a dropped connection is retried on its own before it shows as failed.
          finish = () =>
            outcome === 'ok'
              ? resolve(view('att_late', file))
              : reject(new DaemonCallError(422, '', 'the daemon refused it'));
        }),
    });
    const hold = () => composer.root.findAllByProps({ 'data-composer-attachments-hold': '' })[0];
    run(() =>
      composer.root
        .findByType('textarea')
        .props.onChange({ currentTarget: { value: 'see the attached', selectionStart: 16, selectionEnd: 16 } }),
    );
    expect(hold()).toBeUndefined();
    expect(submit().props.disabled).toBe(false);
    run(() =>
      composer.root.findByType('textarea').props.onPaste({ clipboardData: { files: [png()] }, preventDefault() {} }),
    );
    // Still going up: the send says so instead of leaving without the file.
    expect(submit().props.disabled).toBe(true);
    expect(hold()?.props.role).toBe('status');
    expect(hold()?.children.join('')).toContain('Waiting for your files to finish uploading');
    await runAsync(async () => form().props.onSubmit({ preventDefault() {} }));
    expect(sent).toEqual([]);
    // Failed: the typed words are enough for a send on their own, so only the notice stops it.
    await runAsync(async () => finish?.());
    await settleUntil(() => strip()?.props.entries[0]?.status === 'failed', 'the upload to fail', runAsync);
    expect(submit().props.disabled).toBe(true);
    expect(hold()?.props.role).toBe('alert');
    expect(hold()?.children.join('')).toBe(
      'shot.png did not upload, so this message is not sent yet. Retry or remove it first.',
    );
    await runAsync(async () => form().props.onSubmit({ preventDefault() {} }));
    expect(sent).toEqual([]);
    // Retried, it rides the send.
    outcome = 'ok';
    run(() => strip()?.props.onRetry(strip()?.props.entries[0]));
    await runAsync(async () => finish?.());
    await settleUntil(() => strip()?.props.entries[0]?.status === 'ready', 'the retry', runAsync);
    expect(hold()).toBeUndefined();
    expect(submit().props.disabled).toBe(false);
    await runAsync(async () => form().props.onSubmit({ preventDefault() {} }));
    expect(sent).toEqual([{ message: 'see the attached', attachmentIds: ['att_late'], now: false }]);
    run(() => composer.unmount());
  });

  test('says how many files did not upload when there are several', () => {
    const one = (name: string) => ({ localId: name, file: new File([], name), status: 'failed' as const });
    expect(attachmentHoldNotice(false, [one('a.png'), one('b.png')])).toEqual({
      failed: true,
      text: '2 files did not upload, so this message is not sent yet. Retry or remove them first.',
    });
    expect(attachmentHoldNotice(false, [])).toBeNull();
  });

  test('a ferret change shows the new ferret’s own files, not the previous ferret’s (which stay on its shelf)', async () => {
    const { composer, strip } = mountComposer({ upload: async file => view('att_x', file) });
    run(() =>
      composer.root.findByType('textarea').props.onPaste({ clipboardData: { files: [png()] }, preventDefault() {} }),
    );
    await settleUntil(() => strip()?.props.entries[0]?.status === 'ready', 'the upload', runAsync);
    run(() =>
      composer.update(
        <Composer
          api={{ send: async () => ({}) as never }}
          daemon={daemon}
          draftStore={new DaemonDraftStore(new MemoryStorage())}
          ferretId="f2"
          uploadAttachment={async file => view('att_y', file)}
        />,
      ),
    );
    expect(composer.root.findAllByType(PendingAttachmentStrip)).toHaveLength(0);
    run(() => composer.unmount());
  });

  test('with no uploader of its own the composer uploads through the half’s client', async () => {
    const calls: { route: string; ferretId: string | undefined }[] = [];
    const client = fakeClient(async call => {
      calls.push({ route: call.route, ferretId: call.params.ferretId });
      return { ...view('att_c', png()), mime: 'image/png' };
    });
    const composer = render(
      withClient(
        <Composer
          api={{ send: async () => ({}) as never }}
          daemon={daemon}
          draftStore={new DaemonDraftStore(new MemoryStorage())}
          ferretId="carrier"
        />,
        client,
      ),
    );
    run(() =>
      composer.root.findByType('textarea').props.onPaste({ clipboardData: { files: [png()] }, preventDefault() {} }),
    );
    await settleUntil(
      () => composer.root.findAllByType(PendingAttachmentStrip)[0]?.props.entries[0]?.status === 'ready',
      'the client upload',
      runAsync,
    );
    expect(calls).toEqual([{ route: 'POST /v1/ferrets/:ferretId/attachments', ferretId: 'carrier' }]);
    run(() => composer.unmount());
  });

  test('the status line carries the host’s runtime chips and the context ring', () => {
    const { composer } = mountComposer({
      upload: async file => view('a', file),
      context: { usedTokens: 118_000, windowTokens: 1_000_000, percent: 11.8, at: '2026-10-30T08:00:00.000Z' },
      statusSlot: <span data-runtime-chips="">opus</span>,
    });
    const status = composer.root.findByProps({ 'data-composer-status': '' });
    expect(status.findByProps({ 'data-runtime-chips': '' }).children).toEqual(['opus']);
    expect(status.findByProps({ 'data-context-ring': '' }).props.title).toBe('118k of 1M tokens (12%)');
    run(() => composer.unmount());
  });

  test('the status line draws no ring while the context is unknown', () => {
    const { composer } = mountComposer({ upload: async file => view('a', file) });
    const status = composer.root.findByProps({ 'data-composer-status': '' });
    expect(status.findAllByProps({ 'data-context-ring': '' })).toEqual([]);
    run(() => composer.unmount());
  });

  test('a tap on the ring goes where the host sends it, and a compaction shows on it', () => {
    const opened: string[] = [];
    const { composer } = mountComposer({
      upload: async file => view('a', file),
      context: { usedTokens: 50_000, windowTokens: 200_000, percent: 25, at: '2026-10-30T08:00:00.000Z' },
      compacting: true,
      onOpenContext: () => opened.push('usage'),
    });
    const ring = composer.root.findByProps({ 'data-context-ring': '' });
    expect(ring.props['data-compacting']).toBe('');
    run(() => ring.props.onClick());
    expect(opened).toEqual(['usage']);
    run(() => composer.unmount());
  });
});

describe('composer uploads over a connection that drops', () => {
  type Hook = ReturnType<typeof useComposerAttachments>;
  const photo = (index: number) => new File([new Uint8Array([index])], `${String(index)}.jpg`, { type: 'image/jpeg' });

  const mountHook = (
    upload: ComposerAttachmentUploader,
    wait: RetryWait = async () => undefined,
    defer?: { readonly offline: () => boolean },
  ) => {
    const hook: { current?: Hook } = {};
    const Probe = () => {
      hook.current = useComposerAttachments(upload, 'scope', wait, defer !== undefined, defer?.offline);
      return null;
    };
    const rendered = render(<Probe />);
    const state = (): Hook => {
      if (hook.current === undefined) throw new Error('the hook has not rendered');
      return hook.current;
    };
    return { rendered, state };
  };

  test(`no more than ${MAX_CONCURRENT_UPLOADS} files upload at once, and the rest say they are waiting`, async () => {
    let inFlight = 0;
    let most = 0;
    const releases: (() => void)[] = [];
    const { rendered, state } = mountHook(async file => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise<void>(resolve => releases.push(resolve));
      inFlight -= 1;
      return view(`att_${file.name}`, file);
    });
    run(() => state().add(Array.from({ length: 7 }, (_, index) => photo(index))));
    expect(inFlight).toBe(MAX_CONCURRENT_UPLOADS);
    expect(state().entries.filter(entry => entry.note === UPLOAD_QUEUED_COPY)).toHaveLength(7 - MAX_CONCURRENT_UPLOADS);
    while (state().entries.some(entry => entry.status !== 'ready')) {
      await runAsync(async () => {
        for (const release of releases.splice(0)) release();
        await new Promise(resolve => setTimeout(resolve, 0));
      });
    }
    expect(most).toBe(MAX_CONCURRENT_UPLOADS);
    expect(state().readyIds).toHaveLength(7);
    expect(state().entries.some(entry => entry.note !== undefined)).toBe(false);
    run(() => rendered.unmount());
  });

  test('a dropped connection is retried on its own, saying so, and the file ends ready', async () => {
    let calls = 0;
    const waits: number[] = [];
    const notes: (string | undefined)[] = [];
    const { rendered, state } = mountHook(
      async file => {
        calls += 1;
        if (calls < 3) throw new Error('the relay socket closed');
        return view('att_ok', file);
      },
      async milliseconds => {
        waits.push(milliseconds);
        // Read once React has rendered what the hook set just before it waited — waited for, not a fixed
        // number of turns: how many React takes is its business, and a count that held on one runner did not.
        const attempt = `(${waits.length + 1} of`;
        for (let turn = 0; turn < 1_500 && !state().entries[0]?.note?.includes(attempt); turn += 1)
          await new Promise(resolve => setTimeout(resolve, 0));
        notes.push(state().entries[0]?.note);
      },
    );
    run(() => state().add([photo(1)]));
    await settleUntil(() => state().entries[0]?.status === 'ready', 'the retried upload', runAsync);
    expect(calls).toBe(3);
    expect(waits).toEqual(UPLOAD_RETRY_DELAYS_MS.slice(0, 2));
    expect(notes).toEqual(['connection dropped — retrying (2 of 4)', 'connection dropped — retrying (3 of 4)']);
    expect(state().entries[0]?.note).toBeUndefined();
    run(() => rendered.unmount());
  });

  test('a connection that never comes back fails after every attempt, and says why', async () => {
    let calls = 0;
    const { rendered, state } = mountHook(async () => {
      calls += 1;
      throw new Error('the relay socket closed');
    });
    run(() => state().add([photo(1)]));
    await settleUntil(() => state().entries[0]?.status === 'failed', 'the upload to give up', runAsync);
    expect(calls).toBe(UPLOAD_ATTEMPTS);
    expect(state().entries[0]?.error).toBe(`${UPLOAD_CONNECTION_DROPPED_COPY} — try again`);
    run(() => rendered.unmount());
  });

  test('beside an outbox, a browser that knows it is offline defers the file without trying', async () => {
    let calls = 0;
    const { rendered, state } = mountHook(
      async file => {
        calls += 1;
        return view('att_ok', file);
      },
      undefined,
      { offline: () => true },
    );
    run(() => state().add([photo(1)]));
    await settleUntil(() => state().entries[0]?.status === 'deferred', 'the deferral', runAsync);
    expect(calls).toBe(0);
    expect(state().entries[0]?.note).toBe(UPLOAD_DEFERRED_COPY);
    expect(state().deferred).toHaveLength(1);
    expect(state().failed).toEqual([]);
    run(() => rendered.unmount());
  });

  test('beside an outbox, a connection that drops and stays down defers instead of failing', async () => {
    let calls = 0;
    let offline = false;
    const { rendered, state } = mountHook(
      async () => {
        calls += 1;
        throw new Error('the relay socket closed');
      },
      undefined,
      { offline: () => offline },
    );
    run(() => state().add([photo(1)]));
    await settleUntil(() => state().entries[0]?.status === 'deferred', 'the deferral after every attempt', runAsync);
    expect(calls).toBe(UPLOAD_ATTEMPTS);
    // A drop the browser confirms as offline defers at once, instead of waiting through the retries.
    offline = false;
    calls = 0;
    run(() => state().retry(state().entries[0] as never));
    offline = true;
    await settleUntil(() => state().entries[0]?.status === 'deferred', 'the deferral while offline', runAsync);
    expect(calls).toBe(1);
    run(() => rendered.unmount());
  });

  test('beside an outbox, a refusal the daemon gave a reason for still fails', async () => {
    const { rendered, state } = mountHook(
      async () => {
        throw new DaemonCallError(415, 'attachment_unsupported_mime', 'unsupported image type');
      },
      undefined,
      { offline: () => false },
    );
    run(() => state().add([photo(1)]));
    await settleUntil(() => state().entries[0]?.status === 'failed', 'the refusal', runAsync);
    expect(state().deferred).toEqual([]);
    run(() => rendered.unmount());
  });

  test('a deferred file says it uploads when the connection is back, and offers a retry', () => {
    const file = photo(1);
    const tree = render(
      <PendingAttachmentStrip
        entries={[{ localId: 'l1', file, status: 'deferred', note: UPLOAD_DEFERRED_COPY }]}
        onRemove={() => undefined}
        onRetry={() => undefined}
      />,
    );
    const json = JSON.stringify(tree.toJSON());
    expect(json).toContain(UPLOAD_DEFERRED_COPY);
    expect(tree.root.findAll(node => node.props['aria-label'] === `Retry ${file.name}`)).toHaveLength(1);
    run(() => tree.unmount());
  });

  test('a refusal the daemon gave a reason for is not retried', async () => {
    let calls = 0;
    const { rendered, state } = mountHook(async () => {
      calls += 1;
      throw new DaemonCallError(415, 'attachment_unsupported_mime', 'unsupported image type');
    });
    run(() => state().add([photo(1)]));
    await settleUntil(() => state().entries[0]?.status === 'failed', 'the refusal', runAsync);
    expect(calls).toBe(1);
    expect(state().entries[0]?.error).toBe("That file type isn't supported");
    run(() => rendered.unmount());
  });

  test('a file removed while it waits to retry is never uploaded again', async () => {
    let calls = 0;
    let removeNow: (() => void) | undefined;
    const { rendered, state } = mountHook(
      async () => {
        calls += 1;
        throw new Error('the relay socket closed');
      },
      async () => removeNow?.(),
    );
    run(() => state().add([photo(1)]));
    removeNow = () => {
      const entry = state().entries[0];
      if (entry !== undefined) state().remove(entry);
    };
    await settleUntil(() => state().entries.length === 0, 'the removal', runAsync);
    await runAsync(async () => await new Promise(resolve => setTimeout(resolve, 0)));
    expect(calls).toBe(1);
    run(() => rendered.unmount());
  });

  const bigFile = () => {
    const file = new File([new Uint8Array([1])], 'clip.mov', { type: 'video/quicktime' });
    Object.defineProperty(file, 'size', { value: 30 * 1024 * 1024 });
    return file;
  };

  test('removing a file that is still sending is Cancel: the upload is told to stop', async () => {
    let signal: AbortSignal | undefined;
    const { rendered, state } = mountHook(async (file, hooks) => {
      signal = hooks?.signal;
      await new Promise<never>((_resolve, reject) =>
        hooks?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
      );
      return view('att_x', file);
    });
    run(() => state().add([bigFile()]));
    await settleUntil(() => signal !== undefined, 'the upload to start', runAsync);
    expect(signal?.aborted).toBe(false);
    run(() => state().remove(state().entries[0] as never));
    expect(signal?.aborted).toBe(true);
    // Cancel is the person's own: the computer is told to forget the upload.
    expect(signal?.reason).toBe(UPLOAD_CANCEL);
    expect(state().entries).toEqual([]);
    run(() => rendered.unmount());
  });

  test('leaving the chat stops the sending without the Cancel reason, so the computer keeps the upload', async () => {
    let signal: AbortSignal | undefined;
    const { rendered, state } = mountHook(async (file, hooks) => {
      signal = hooks?.signal;
      await new Promise<never>((_resolve, reject) =>
        hooks?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
      );
      return view('att_x', file);
    });
    run(() => state().add([bigFile()]));
    await settleUntil(() => signal !== undefined, 'the upload to start', runAsync);
    run(() => state().clear());
    expect(signal?.aborted).toBe(true);
    expect(signal?.reason).not.toBe(UPLOAD_CANCEL);
    run(() => rendered.unmount());
  });

  test('the chip says how far a big file is, as the uploader reports it', async () => {
    let release: () => void = () => undefined;
    const { rendered, state } = mountHook(async (file, hooks) => {
      hooks?.progress?.({ state: 'receiving', sent: 5 * 1024 * 1024, total: 30 * 1024 * 1024 });
      await new Promise<void>(resolve => {
        release = resolve;
      });
      return view('att_big', file);
    });
    run(() => state().add([bigFile()]));
    await settleUntil(() => state().entries[0]?.note === '5.0 MB of 30 MB', 'the progress', runAsync);
    run(() => release());
    await settleUntil(() => state().entries[0]?.status === 'ready', 'the file to be ready', runAsync);
    run(() => rendered.unmount());
  });

  test('a file above 20 MiB with no connection waits for it and says so; it is never handed to the device outbox', async () => {
    let offline = true;
    let started = 0;
    const waits: number[] = [];
    const { rendered, state } = mountHook(
      async file => {
        started += 1;
        return view('att_big', file);
      },
      async ms => {
        waits.push(ms);
        offline = false;
      },
      { offline: () => offline },
    );
    run(() => state().add([bigFile()]));
    await settleUntil(
      () => state().entries[0]?.status === 'ready',
      'the file to go once the connection is back',
      runAsync,
    );
    expect(waits).toEqual([3_000]);
    expect(started).toBe(1);
    expect(state().deferred).toEqual([]);
    run(() => rendered.unmount());
  });

  test('a small file with no connection still waits on the device, as before', async () => {
    const { rendered, state } = mountHook(
      async file => view('att_s', file),
      async () => undefined,
      {
        offline: () => true,
      },
    );
    run(() => state().add([photo(1)]));
    expect(state().entries[0]?.status).toBe('deferred');
    run(() => rendered.unmount());
  });
});

describe('a connection lost on the way, with the real error', () => {
  test('a small photo goes to "waits for the connection" instead of failing', async () => {
    const hook: { current?: ReturnType<typeof useComposerAttachments> } = {};
    const Probe = () => {
      hook.current = useComposerAttachments(
        async () => {
          throw new DaemonCallError(
            0,
            'carrier_outage',
            'The connection to this machine was lost before it answered.',
            undefined,
            true,
          );
        },
        '["d1","F1"]',
        async () => undefined,
        true,
        () => false,
      );
      return null;
    };
    const rendered = render(<Probe />);
    run(() => hook.current?.add([new File([new Uint8Array([1])], 'a.jpg', { type: 'image/jpeg' })]));
    await settleUntil(() => hook.current?.entries[0]?.status === 'deferred', 'the file to be put aside', runAsync);
    expect(hook.current?.entries[0]?.status).toBe('deferred');
    expect(hook.current?.failed).toEqual([]);
    run(() => rendered.unmount());
  });
});

describe('the shelf: leaving a chat keeps its files', () => {
  type Hook = ReturnType<typeof useComposerAttachments>;
  const photo = (index: number) => new File([new Uint8Array([index])], `${String(index)}.jpg`, { type: 'image/jpeg' });
  const mountAt = (key: string, upload: ComposerAttachmentUploader) => {
    const hook: { current?: Hook } = {};
    const Probe = () => {
      hook.current = useComposerAttachments(upload, key, async () => undefined);
      return null;
    };
    const rendered = render(<Probe />);
    const state = (): Hook => {
      if (hook.current === undefined) throw new Error('the hook has not rendered');
      return hook.current;
    };
    return { rendered, state };
  };
  const pending = () => {
    const releases: (() => void)[] = [];
    const progress: ((report: { state: 'receiving'; sent: number; total: number }) => void)[] = [];
    const upload: ComposerAttachmentUploader = async (file, hooks) => {
      progress.push(report => hooks?.progress?.(report));
      await new Promise<void>(resolve => releases.push(resolve));
      return view(`att_${file.name}`, file);
    };
    return { upload, releases, progress };
  };

  test('leave in the middle, come back: the chip is there with its progress, and it ends ready', async () => {
    const mid = pending();
    const first = mountAt('["d1","F1"]', mid.upload);
    run(() => first.state().add([photo(1)]));
    await settleUntil(() => mid.progress.length === 1, 'the upload to start', runAsync);
    run(() => mid.progress[0]?.({ state: 'receiving', sent: 5, total: 10 }));
    run(() => first.rendered.unmount());
    // Another chat is shown meanwhile; it has nothing.
    const other = mountAt('["d1","F2"]', pending().upload);
    expect(other.state().entries).toEqual([]);
    run(() => other.rendered.unmount());
    // Back: the same chip, going up, with its words.
    const back = mountAt('["d1","F1"]', mid.upload);
    expect(back.state().entries).toHaveLength(1);
    expect(back.state().entries[0]?.status).toBe('uploading');
    expect(back.state().entries[0]?.note).toContain('5');
    run(() => mid.releases[0]?.());
    await settleUntil(() => back.state().entries[0]?.status === 'ready', 'ready', runAsync);
    expect(back.state().readyIds).toEqual(['att_1.jpg']);
    run(() => back.rendered.unmount());
  });

  test('a file that was ready but not sent is still on the chat’s shelf on coming back', async () => {
    const done = mountAt('["d1","F1"]', async file => view('att_x', file));
    run(() => done.state().add([photo(2)]));
    await settleUntil(() => done.state().entries[0]?.status === 'ready', 'ready', runAsync);
    run(() => done.rendered.unmount());
    const back = mountAt('["d1","F1"]', async file => view('att_y', file));
    expect(back.state().readyIds).toEqual(['att_x']);
    run(() => back.rendered.unmount());
  });

  test('two chats at once keep their own files; a send that was taken clears only its own chat', async () => {
    const a = mountAt('["d1","F1"]', async file => view('att_a', file));
    const b = mountAt('["d1","F2"]', async file => view('att_b', file));
    run(() => a.state().add([photo(3)]));
    run(() => b.state().add([photo(4)]));
    await settleUntil(() => a.state().readyIds.length === 1 && b.state().readyIds.length === 1, 'ready', runAsync);
    run(() => a.state().clear());
    expect(a.state().entries).toEqual([]);
    expect(b.state().readyIds).toEqual(['att_b']);
    run(() => a.rendered.unmount());
    run(() => b.rendered.unmount());
  });

  test('the three at once count per machine, not per chat', async () => {
    let inFlight = 0;
    let most = 0;
    const releases: (() => void)[] = [];
    const upload: ComposerAttachmentUploader = async file => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise<void>(resolve => releases.push(resolve));
      inFlight -= 1;
      return view(`att_${file.name}`, file);
    };
    const a = mountAt('["d1","F1"]', upload);
    const b = mountAt('["d1","F2"]', upload);
    const other = mountAt('["d2","F1"]', upload);
    run(() => a.state().add([photo(1), photo(2)]));
    run(() => b.state().add([photo(3), photo(4)]));
    run(() => other.state().add([photo(5)]));
    // Three on machine d1 and one on d2.
    expect(inFlight).toBe(MAX_CONCURRENT_UPLOADS + 1);
    while ([a, b, other].some(mounted => mounted.state().entries.some(entry => entry.status !== 'ready'))) {
      await runAsync(async () => {
        for (const release of releases.splice(0)) release();
        await new Promise(resolve => setTimeout(resolve, 0));
      });
    }
    expect(most).toBe(MAX_CONCURRENT_UPLOADS + 1);
    for (const mounted of [a, b, other]) run(() => mounted.rendered.unmount());
  });

  test('Cancel after coming back tells the computer to forget the upload', async () => {
    const signals: AbortSignal[] = [];
    const upload: ComposerAttachmentUploader = async (_file, hooks) => {
      if (hooks?.signal !== undefined) signals.push(hooks.signal);
      await new Promise<never>((_resolve, reject) =>
        hooks?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
      );
      throw new Error('unreachable');
    };
    const first = mountAt('["d1","F1"]', upload);
    run(() => first.state().add([photo(6)]));
    await settleUntil(() => signals.length === 1, 'the upload to start', runAsync);
    run(() => first.rendered.unmount());
    const back = mountAt('["d1","F1"]', upload);
    expect(back.state().entries).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(false);
    run(() => back.state().remove(back.state().entries[0] as never));
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[0]?.reason).toBe(UPLOAD_CANCEL);
    run(() => back.rendered.unmount());
  });

  test('a machine that is not paired any more: its uploads are stopped and its shelves are gone', async () => {
    const signals: AbortSignal[] = [];
    const upload: ComposerAttachmentUploader = async (_file, hooks) => {
      if (hooks?.signal !== undefined) signals.push(hooks.signal);
      await new Promise<never>((_resolve, reject) =>
        hooks?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
      );
      throw new Error('unreachable');
    };
    const first = mountAt('["d1","F1"]', upload);
    const keep = mountAt('["d2","F1"]', async file => view('att_k', file));
    run(() => first.state().add([photo(7)]));
    run(() => keep.state().add([photo(8)]));
    await settleUntil(() => signals.length === 1 && keep.state().readyIds.length === 1, 'both', runAsync);
    run(() => first.rendered.unmount());
    run(() => keep.rendered.unmount());
    forgetAttachmentShelves('d1');
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[0]?.reason).not.toBe(UPLOAD_CANCEL);
    const again = mountAt('["d1","F1"]', upload);
    expect(again.state().entries).toEqual([]);
    const kept = mountAt('["d2","F1"]', upload);
    expect(kept.state().readyIds).toEqual(['att_k']);
    run(() => again.rendered.unmount());
    run(() => kept.rendered.unmount());
  });

  test('the same watcher subscribing again (strict mode) finds the shelf in the map, so leaving the chat keeps the files', async () => {
    forgetAttachmentShelves();
    const shelf = shelfFor('["d1","F8"]');
    const listener = () => undefined;
    // The first watcher goes while the shelf is empty: it leaves the map. The same watcher comes back.
    shelf.subscribe(listener)();
    expect(shelfCount()).toBe(0);
    const stop = shelf.subscribe(listener);
    expect(shelfCount()).toBe(1);
    expect(shelfFor('["d1","F8"]')).toBe(shelf);
    stop();
  });

  test('a send that was taken releases exactly its files from the chat it was sent from, shown or not; a file added since stays', async () => {
    const a = mountAt('["d1","F1"]', async file => view(`att_${file.name}`, file));
    const b = mountAt('["d1","F2"]', async file => view(`att_b${file.name}`, file));
    run(() => a.state().add([photo(1), photo(2)]));
    await settleUntil(() => a.state().readyIds.length === 2, 'ready', runAsync);
    // The send is taken with these two files; the person goes to the other chat before the answer.
    const sent = a.state().entries;
    run(() => a.rendered.unmount());
    // …and while away, the answer arrives: released through the OTHER chat's hook, for chat A's key.
    run(() => b.state().release('["d1","F1"]', sent));
    // Coming back: nothing of the sent files is on the shelf, so nothing goes with the next message.
    const back = mountAt('["d1","F1"]', async file => view(`att_${file.name}`, file));
    expect(back.state().entries).toEqual([]);
    // A file added after the send was taken is not one of those: it stays.
    run(() => back.state().add([photo(3)]));
    await settleUntil(() => back.state().readyIds.length === 1, 'ready', runAsync);
    const later = back.state().entries;
    run(() => back.state().add([photo(4)]));
    await settleUntil(() => back.state().readyIds.length === 2, 'ready', runAsync);
    run(() => back.state().release('["d1","F1"]', later));
    expect(back.state().readyIds).toEqual(['att_4.jpg']);
    run(() => back.rendered.unmount());
    run(() => b.rendered.unmount());
  });

  test('an empty shelf nobody watches leaves the map', () => {
    forgetAttachmentShelves();
    const one = mountAt('["d1","F9"]', async file => view('att_z', file));
    expect(shelfCount()).toBe(1);
    run(() => one.rendered.unmount());
    expect(shelfCount()).toBe(0);
  });
});

describe('the width of a file chip', () => {
  const chipClasses = (entries: readonly Parameters<typeof PendingAttachmentStrip>[0]['entries'][number][]) =>
    render(<PendingAttachmentStrip entries={entries} onRemove={() => undefined} onRetry={() => undefined} />)
      .root.findAllByType('li')
      .map(node => String(node.props.className));

  test('a file that is ready is as wide as its words need, 230 at least and 320 at most, and never wider than the screen less its margins', () => {
    const [ready] = chipClasses([{ localId: 'l1', file: new File([new Uint8Array([1])], 'a.txt'), status: 'ready' }]);
    expect(ready).toContain('min-w-[min(230px,calc(100vw_-_2rem))]');
    expect(ready).toContain('max-w-[320px]');
  });

  test('a file that failed stands wide enough to read its reason, never wider than the screen less its margins', () => {
    const [failed] = chipClasses([
      { localId: 'l1', file: new File([new Uint8Array([1])], 'a.txt'), status: 'failed', note: 'did not upload' },
    ]);
    expect(failed).toContain('min-w-[min(320px,calc(100vw_-_2rem))]');
    expect(failed).toContain('max-w-[320px]');
  });
});
