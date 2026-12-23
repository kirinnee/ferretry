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
import {
  UPLOAD_CONNECTION_DROPPED_COPY,
  UPLOAD_DEFERRED_COPY,
  UPLOAD_QUEUED_COPY,
} from '../../../../app/composer/attachments.ts';
import { daemonConnection, DaemonCallError, daemonFerretKey } from '../../../../app/composer/seam.ts';
import { DaemonDraftStore, type DraftStorage } from '../../../../app/composer/drafts.ts';
import { composerQuoteTarget, writeMdComposePref } from '@ferretry/app';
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

  const attachOne = async (
    composer: ReturnType<typeof mountComposer>['composer'],
    strip: ReturnType<typeof mountComposer>['strip'],
  ) => {
    run(() => composer.root.findByProps({ 'data-composer-attach': '' }).props.onClick());
    const files = composer.root
      .findAllByType(ComposerAddMenu)[0]
      ?.props.actions.find((entry: { key: string }) => entry.key === 'files');
    run(() => files.onSelect());
    run(() =>
      composer.root
        .findByProps({ type: 'file', accept: undefined })
        .props.onChange({ currentTarget: { files: [png()], value: '' } }),
    );
    await settleUntil(() => strip()?.props.entries[0]?.status === 'ready', 'the upload to finish', runAsync);
  };

  const scope = { daemonId: daemon.daemonId, ferretId: 'f1' };

  test('an answer’s files go as one message under the box’s lock, and only the files that went leave: the words stay, a file added meanwhile stays', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const sent: { message: string; attachmentIds: string[] }[] = [];
    let counter = 0;
    const { composer, strip } = mountComposer({
      upload: async file => {
        counter += 1;
        return view(`att_${counter}`, file);
      },
      api: {
        send: async (_id: string, request: unknown) => {
          sent.push(request as { message: string; attachmentIds: string[] });
          await gate;
          return { disposition: 'queued' } as never;
        },
      },
    });
    run(() =>
      composer.root
        .findByType('textarea')
        .props.onChange({ currentTarget: { value: 'my words', selectionStart: 8, selectionEnd: 8 } }),
    );
    await attachOne(composer, strip);
    const target = composerQuoteTarget(scope);
    let first: Promise<unknown> = Promise.resolve();
    run(() => {
      first = target?.sendFiles?.('Files for my answer to ^A9, which follows.', 'seed-1') ?? Promise.resolve();
    });
    // A second press while the first is unanswered is no second message.
    const second = await target?.sendFiles?.('Files for my answer to ^A9, which follows.', 'seed-1');
    expect(second?.kind).toBe('refused');
    // A file added while the first is pending is not this press's.
    await attachOne(composer, strip);
    release();
    expect(await first).toEqual({ kind: 'sent' });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.attachmentIds).toEqual(['att_1']);
    await settleUntil(() => strip()?.props.entries.length === 1, 'only the sent file to leave', runAsync);
    expect(strip()?.props.entries[0]?.view?.id).toBe('att_2');
    expect(composer.root.findByType('textarea').props.value).toBe('my words');
    run(() => composer.unmount());
  });

  test('a batch that may have arrived is frozen: the next press resumes THAT batch even with the chip taken out, and an answer waits', async () => {
    const sent: { attachmentIds: string[] }[] = [];
    const ids: (string | undefined)[] = [];
    let lost = true;
    const { composer, strip } = mountComposer({
      upload: async file => view(`att_${'a'.repeat(64)}`, file),
      api: {
        send: async (_id: string, request: unknown, requestId?: string) => {
          sent.push(request as { attachmentIds: string[] });
          ids.push(requestId);
          if (lost) throw new Error('the link dropped');
          return { disposition: 'queued' } as never;
        },
      },
    });
    await attachOne(composer, strip);
    const target = composerQuoteTarget(scope);
    const first = await target?.sendFiles?.('Files for my answer to ^A9, which follows.', 'item-3');
    expect(first?.kind).toBe('refused');
    expect(first).toMatchObject({ held: true });
    // The person takes every chip out: the held batch is still the one to settle first.
    run(() => strip()?.props.onRemove(strip()?.props.entries[0]));
    await settleUntil(
      () => composer.root.findAllByType(PendingAttachmentStrip).length === 0,
      'the chip to go',
      runAsync,
    );
    lost = false;
    const second = await target?.sendFiles?.('Files for my answer to ^A9, which follows.', 'item-3');
    expect(second).toEqual({ kind: 'sent' });
    expect(sent.map(each => each.attachmentIds)).toEqual([[`att_${'a'.repeat(64)}`], [`att_${'a'.repeat(64)}`]]);
    // The same id both times, bounded (the machine caps ids at 128), and named by nothing about the files.
    expect(ids[0]).toBeDefined();
    expect(ids[1]).toBe(ids[0]);
    expect((ids[0] ?? '').length).toBeLessThanOrEqual(128);
    // Settled: nothing is held any more, so an answer may go.
    expect(await target?.sendFiles?.('x', 'item-3')).toEqual({ kind: 'none' });
    run(() => composer.unmount());
  });

  test('Discard keeps the record while the machine cannot confirm the cancel; an ordinary Send never takes the held files', async () => {
    let cancelWorks = false;
    const sent: unknown[] = [];
    const { composer, strip, form } = mountComposer({
      upload: async file => view('att_1', file),
      api: {
        send: async (_id: string, request: unknown) => {
          sent.push(request);
          throw new Error('the link dropped');
        },
        cancelSend: async () => {
          if (!cancelWorks) throw new Error('not known');
          return {} as never;
        },
      },
    });
    await attachOne(composer, strip);
    const target = composerQuoteTarget(scope);
    expect((await target?.sendFiles?.('Files for my answer to ^A9, which follows.', 'item-4'))?.kind).toBe('refused');
    // An ordinary Send does not send the held chips a second time.
    run(() =>
      composer.root
        .findByType('textarea')
        .props.onChange({ currentTarget: { value: 'hello', selectionStart: 5, selectionEnd: 5 } }),
    );
    await runAsync(async () => form().props.onSubmit({ preventDefault() {} }));
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(composer.toJSON())).toContain('still waiting or unconfirmed');
    // The machine cannot confirm the cancel: the record stays.
    expect(await target?.discardFiles?.('item-4')).toBe('unknown');
    expect((await target?.sendFiles?.('x', 'item-4'))?.kind).toBe('refused');
    cancelWorks = true;
    expect(await target?.discardFiles?.('item-4')).toBe('discarded');
    run(() => composer.unmount());
  });

  test('the owner is never locked out: a second Send goes anyway, and a held record the machine does not know ends by itself', async () => {
    const sent: { message: string }[] = [];
    const known = false;
    const { composer, strip, form } = mountComposer({
      upload: async file => view('att_1', file),
      api: {
        send: async (_id: string, request: unknown) => {
          sent.push(request as { message: string });
          if (sent.length === 1) throw new Error('the link dropped');
          return { disposition: 'queued' } as never;
        },
        cancelSend: async () => {
          if (known) return {} as never;
          throw new DaemonCallError(404, 'not_found', 'no such send');
        },
      },
    });
    await attachOne(composer, strip);
    const target = composerQuoteTarget(scope);
    expect((await target?.sendFiles?.('Files for my answer to ^A9, which follows.', 'item-5'))?.kind).toBe('refused');
    run(() =>
      composer.root
        .findByType('textarea')
        .props.onChange({ currentTarget: { value: 'hello', selectionStart: 5, selectionEnd: 5 } }),
    );
    // First press: says why, and what a second press does.
    await runAsync(async () => form().props.onSubmit({ preventDefault() {} }));
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(composer.toJSON())).toContain('Press Send again to send this message anyway');
    // Second press: goes, and may then send the files twice (said plainly).
    await runAsync(async () => form().props.onSubmit({ preventDefault() {} }));
    expect(sent.map(each => each.message).at(-1)).toContain('hello');
    run(() => composer.unmount());
    // A record from before a reload that the machine knows nothing of ends by itself on the next press.
    const key = `${daemonFerretKey(scope)}\u0000item-6`;
    globalThis.localStorage.setItem(
      'fy.files-first.v1',
      JSON.stringify({ [key]: { id: 'ff-gone', message: 'm', attachmentIds: ['att_1'] } }),
    );
    const second = mountComposer({
      upload: async file => view('att_1', file),
      api: {
        send: async () => ({ disposition: 'queued' }) as never,
        cancelSend: async () => {
          throw new DaemonCallError(404, 'not_found', 'no such send');
        },
      },
    });
    const out = await composerQuoteTarget(scope)?.sendFiles?.('x', 'item-6');
    expect(out?.kind).toBe('refused');
    expect(JSON.stringify(out)).toContain('knows no such');
    expect(globalThis.localStorage.getItem('fy.files-first.v1') ?? '{}').not.toContain('ff-gone');
    run(() => second.composer.unmount());
  });

  test('files whose send fails stay in the box and nothing is said to have gone', async () => {
    const { composer, strip } = mountComposer({
      upload: async file => view('att_1', file),
      api: {
        send: async () => {
          throw new DaemonCallError(400, 'invalid', 'an attached file could not be handed to the agent');
        },
      },
    });
    await attachOne(composer, strip);
    const out = await composerQuoteTarget(scope)?.sendFiles?.('Files for my answer to ^A9, which follows.', 'seed-2');
    expect(out?.kind).toBe('refused');
    expect(composer.root.findAllByType(PendingAttachmentStrip)).toHaveLength(1);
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
    expect(strip()?.props.entries.map((entry: { file: File }) => entry.file.name)).toEqual(['note.m4a', 'shot.png']);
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
    expect(strip()?.props.entries[1]?.error).toBe('Files must be 20 MiB or smaller');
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

  test('a ferret change forgets the previous ferret’s files', async () => {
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
});
