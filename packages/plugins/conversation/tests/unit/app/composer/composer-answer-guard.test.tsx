/**
 * The ONE guard of a message box while an answer that carries files is on its way: taken at once by the press, bound to this mounted box,
 * the whole box stands still, ordinary Send finds it taken (and the other way round), and it is given back. Over the REAL composer.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  DaemonCallError,
  composerMarksOf,
  composerQuoteTarget,
  setComposerMarks,
  writeMdComposePref,
} from '@ferretry/app';
import { ensureDom, render, run, runAsync } from '@ferretry/app/testing';
import type { ReactTestRenderer } from 'react-test-renderer';
import { SEND_UNCONFIRMED_CODE } from '@ferretry/core-mailbox/contract';
import { Composer, type ComposerProps } from '../../../../app/composer/composer.tsx';
import { PendingAttachmentStrip } from '../../../../app/composer/pending-attachments.tsx';
import { fileIdOfEntry } from '../../../../app/composer/composer-shared-items.ts';
import { daemonConnection } from '../../../../app/composer/seam.ts';

ensureDom();

beforeEach(() => writeMdComposePref('off'));
afterEach(() => writeMdComposePref('on'));

const renderers: ReactTestRenderer[] = [];
afterEach(() => {
  run(() => {
    for (const renderer of renderers.splice(0)) renderer.unmount();
  });
});

const daemon = daemonConnection('daemon-guard');
const FERRET = 'session-guard';
const scope = { daemonId: daemon.daemonId, ferretId: FERRET };

const mount = (props: Partial<ComposerProps> = {}) => {
  const sends: unknown[] = [];
  const api = {
    send: (...args: unknown[]) => {
      sends.push(args);
      return new Promise(() => undefined);
    },
  } as never;
  const view = render(<Composer api={api} daemon={daemon} ferretId={FERRET} {...props} />, {
    createNodeMock: node => (node.type === 'textarea' ? { value: '', style: {}, focus: () => undefined } : null),
  });
  renderers.push(view);
  return { view, sends };
};

const textarea = (view: ReactTestRenderer) => view.root.findByType('textarea');
const type = (view: ReactTestRenderer, value: string): void => {
  run(() =>
    textarea(view).props.onChange({
      currentTarget: { value, selectionStart: value.length, selectionEnd: value.length },
    }),
  );
};
/** `run` returns nothing: the value a call gives is carried out through a variable. */
const taking = <T,>(call: () => T): T => {
  let value: T | undefined;
  run(() => {
    value = call();
  });
  return value as T;
};
const target = () => {
  const found = composerQuoteTarget(scope);
  if (found === null) throw new Error('no composer is registered for the scope');
  return found;
};

describe('the box guard of an answer with files, over the real composer', () => {
  test('taken at once: the box stands still, says so, refuses a second taker, and is given back', () => {
    const { view } = mount();
    const first = taking(() => target().grab?.(files => `Sending your answer with ${files} files…`));
    expect(first).toMatchObject({ ok: true });
    expect(textarea(view).props.disabled).toBe(true);
    expect(JSON.stringify(view.toJSON())).toContain('Sending your answer with 0 files…');
    expect(taking(() => target().grab?.(() => 'x'))).toMatchObject({ ok: false });
    // the answer's own words may still be cleared by the page, but nothing else of the box moves
    const token = first?.ok ? first.token : undefined;
    // a ticket that is not this press's frees nothing
    run(() => target().free?.((token ?? 0) + 7));
    expect(textarea(view).props.disabled).toBe(true);
    run(() => target().free?.(token));
    expect(textarea(view).props.disabled).toBeFalsy();
    expect(taking(() => target().grab?.(() => 'again'))).toMatchObject({ ok: true });
  });

  test('ordinary Send finds the guard taken and sends nothing', () => {
    const { view, sends } = mount();
    type(view, 'a message');
    run(() => target().grab?.(() => 'Sending your answer…'));
    const send = view.root.findAll(node => node.type === 'button' && String(node.props.title ?? '').startsWith('Send'));
    for (const button of send) expect(button.props.disabled).toBe(true);
    expect(sends).toEqual([]);
  });

  test('a box that is itself sending a message refuses the guard with a sentence', async () => {
    const { view, sends } = mount();
    type(view, 'a message');
    await runAsync(async () => view.root.findByType('form').props.onSubmit({ preventDefault: () => undefined }));
    await runAsync(async () => {
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    });
    expect(sends.length).toBeGreaterThan(0);
    const refused = taking(() => target().grab?.(() => 'x'));
    expect(refused).toMatchObject({ ok: false });
  });

  test('once unmounted the box confirms nothing and shows no files (an unmounted box is never the same box)', () => {
    const { view } = mount();
    const handle = target();
    const taken = taking(() => handle.grab?.(() => 'x'));
    const token = taken?.ok ? taken.token : undefined;
    // this test unmounts the box itself: the shared clean-up must not unmount it a second time
    renderers.splice(renderers.indexOf(view), 1);
    run(() => view.unmount());
    expect(handle.same?.([], token)).toBe(false);
  });
});

describe('the guard and a message not confirmed yet', () => {
  test('an earlier message that is not confirmed refuses the guard with a sentence, and nothing is held', async () => {
    const sendsOf: string[] = [];
    const api = {
      send: async () => {
        sendsOf.push('x');
        throw new DaemonCallError(409, SEND_UNCONFIRMED_CODE, 'typed, never shown', {
          error: 'typed, never shown',
          code: SEND_UNCONFIRMED_CODE,
          sendId: 'send-9',
        });
      },
      submitSend: async () => ({ sendId: 'send-9' }),
    } as never;
    const view = render(<Composer api={api} daemon={daemon} ferretId={FERRET} />, {
      createNodeMock: node => (node.type === 'textarea' ? { value: '', style: {}, focus: () => undefined } : null),
    });
    renderers.push(view);
    type(view, 'look at the emails');
    await runAsync(async () => view.root.findByType('form').props.onSubmit({ preventDefault: () => undefined }));
    expect(view.root.findAll(node => node.props['data-unconfirmed-action'] !== undefined).length).toBeGreaterThan(0);
    const refused = taking(() => target().grab?.(() => 'x'));
    expect(refused).toMatchObject({ ok: false });
    expect(JSON.stringify(refused)).toContain('not confirmed yet');
    expect(textarea(view).props.disabled).toBeFalsy();
  });
});

describe('bound to its item: the composer now shows another one', () => {
  test('the guard of an earlier item is gone, its ticket frees and clears nothing of the new item, and the new item can take its own', async () => {
    const { view } = mount();
    const taken = taking(() => target().grab?.(() => 'Sending your answer…'));
    const token = taken?.ok ? taken.token : undefined;
    expect(textarea(view).props.disabled).toBe(true);
    const other = { daemonId: daemon.daemonId, ferretId: 'session-other' };
    const api = { send: async () => undefined } as never;
    try {
      run(() => view.update(<Composer api={api} daemon={daemon} ferretId={other.ferretId} />));
    } catch (failure) {
      console.log('UPDATE_FAILED', (failure as Error).stack?.split('\n').slice(0, 12).join('\n'));
      throw failure;
    }
    const next = composerQuoteTarget(other);
    expect(next).not.toBeNull();
    expect(textarea(view).props.disabled).toBeFalsy();
    const mine = taking(() => next?.grab?.(() => 'Sending the next answer…'));
    expect(mine).toMatchObject({ ok: true });
    run(() => next?.free?.(token));
    expect(textarea(view).props.disabled).toBe(true);
    expect(next?.same?.([], token)).toBe(false);
    await runAsync(async () => next?.release?.(['att_x'], token));
    expect(textarea(view).props.disabled).toBe(true);
  });
});

describe('a file named in a recorded answer is marked by its stable id, and the mark waits for the box', () => {
  test('a shared (remote) chip has no view: its id comes from the shared id, a local one from its view', () => {
    const remote = { localId: 'shared:att_remote', file: new File([], 'a.png'), status: 'ready' as const };
    const local = { localId: 'x1', file: new File([], 'b.png'), status: 'ready' as const, view: { id: 'att_local' } };
    expect(fileIdOfEntry(remote as never)).toBe('att_remote');
    expect(fileIdOfEntry(local as never)).toBe('att_local');
    expect(
      fileIdOfEntry({ localId: 'uploading:0:x:b.png', file: new File([], 'c.png'), status: 'uploading' } as never),
    ).toBeUndefined();
  });

  test('a mark asked for BEFORE the box mounted (a lazy composer) is still there when it does, and nothing is removed by it', () => {
    const asked = { daemonId: daemon.daemonId, ferretId: 'session-lazy' };
    setComposerMarks(asked, ['att_remote'], 'went with your last answer');
    expect(composerMarksOf(asked).get('att_remote')).toBe('went with your last answer');
    const { view } = mount();
    // another item's box never wears it
    expect(composerMarksOf(scope).size).toBe(0);
    expect(JSON.stringify(view.toJSON())).not.toContain('went with your last answer');
  });

  test('the REAL strip draws the line under the chip that was named in the recorded answer, and keeps the chip with its remove control', () => {
    const entry = {
      localId: 'shared:att_remote',
      file: new File([], 'a.png'),
      status: 'ready' as const,
      size: 4,
      mark: 'went with your last answer',
    };
    const view = render(
      <PendingAttachmentStrip
        entries={[entry]}
        onOpen={() => undefined}
        onRemove={() => undefined}
        onRetry={() => undefined}
      />,
    );
    renderers.push(view);
    expect(JSON.stringify(view.toJSON())).toContain('went with your last answer');
    expect(view.root.findAll(node => node.type === 'button').length).toBeGreaterThan(0);
  });
});
