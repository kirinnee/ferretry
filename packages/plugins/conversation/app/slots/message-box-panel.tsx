/**
 * THE MESSAGE BOX OF A FIRST MESSAGE (`panels['message-box']`, slot `ferrets.message-box`, Ferrets' contract/slots/message-box.slot.ts).
 *
 * The page that starts a ferret hands words and what to do with them; this draws the CHAT'S OWN box for them (its detached mode: the same
 * editing surface, files by the plus, paste and drop, the @ and # lists) — one box, not a second one beside it. It owns nothing the host
 * must keep:
 *   - the WORDS are the host's: the box opens on them, tells every change, and takes a change from outside (the host emptied it);
 *   - the FILES are held here, in memory only, and handed over only at the send (read once, as blobs): they never reach the browser's store;
 *   - ENTER is a new line, only the button or ⌘/Ctrl+Enter sends, because a send starts a ferret and costs quota;
 *   - the send is the host's own promise: resolved = taken (the box empties), rejected = its sentence stands and words and files stay, in
 *     the same order with the same bytes, so a second press is the same request.
 * If this box throws, the host is told and goes on with its plain textarea and the words it already holds.
 */

import { isMessageBoxSlotProps, type MessageBoxFile, type MessageBoxSlotProps } from '@ferretry/core-ferrets/contract';
import type { PanelProps } from '@ferretry/kernel/manifest';
import { Component, type ErrorInfo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useConversationDaemon } from '../client.ts';
import type { AttachmentView } from '../../contract/index.ts';
import type { SendResult } from '@ferretry/core-mailbox/contract';
import type { ComposerApi } from '../composer/composer-api.ts';
import type { ComposerAttachmentUploader } from '../composer/attachment-shelf.ts';
import { Composer } from '../composer/composer.tsx';
import { DaemonDraftStore, type DraftStorage } from '../composer/drafts.ts';
import { daemonConnection, daemonFerretScope } from '../composer/seam.ts';

/** The name a form's box files under (with the form's key); it is never a ferret and never reaches a daemon. */
const FIRST_MESSAGE = 'first-message';

/**
 * The files the box holds, by the form's key and the id the shelf names them with. The shelf keeps its chips when the page is left and
 * opened again (a refused start must not lose them), so the bytes are kept at the same lifetime — in this tab's memory, never in a store —
 * and leave with the send that took them or with the chip a person takes off. One form's files are never another's.
 */
const held = new Map<string, Map<string, File>>();
/** What each held file was called, kept until its send: a chip whose bytes are gone can still be named. */
const names = new Map<string, string>();
const heldOf = (form: string): Map<string, File> => {
  const own = held.get(form) ?? new Map<string, File>();
  held.set(form, own);
  return own;
};
let counter = 0;

const memoryStorage = (): DraftStorage => {
  const values = new Map<string, string>();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => void values.set(key, value) };
};

/** A box that throws is the host's to replace: it is told, and draws nothing. */
class Boundary extends Component<
  { readonly onFailed?: (() => void) | undefined; readonly children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    this.props.onFailed?.();
  }
  override render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

export function MessageBoxPanel(props: PanelProps): ReactNode {
  ((globalThis as { __r?: Record<string, number> }).__r ??= {}).panel = (((globalThis as { __r?: Record<string, number> }).__r ??= {}).panel ?? 0) + 1;
  if (!isMessageBoxSlotProps(props)) return null;
  return (
    <Boundary onFailed={props.onPanelFailed}>
      <FirstMessageBox {...props} />
    </Boundary>
  );
}

function FirstMessageBox(props: MessageBoxSlotProps): ReactNode {
  const { words, onWords, sendLabel, placeholder, labelledBy, blocked, busy, files, onFiles, sendFromHost, formKey } =
    props;
  const daemonKey = useConversationDaemon() ?? '';
  // Computer AND form: the chips are kept under both, so are the bytes (one computer's files are never another's).
  const form = `${FIRST_MESSAGE}:${daemonKey}:${formKey}`;
  const daemonId = useConversationDaemon() ?? '';
  const scope = useMemo(() => daemonFerretScope(daemonConnection(daemonId), form), [daemonId, form]);
  // The box opens on the host's words: a store of its own, in memory, seeded once.
  const [store] = useState(() => {
    const own = new DaemonDraftStore(memoryStorage());
    if (words !== '') own.save(scope, words);
    return own;
  });
  const latest = useRef(props);
  latest.current = props;
  const uploader = useMemo<ComposerAttachmentUploader>(
    () => async file => {
      counter += 1;
      const id = `held-${counter}`;
      heldOf(form).set(id, file);
      names.set(`${form}/${id}`, file.name);
      return {
        id,
        filename: file.name,
        mime: file.type === '' ? 'application/octet-stream' : file.type,
        size: file.size,
        sha256: '',
        createdAt: new Date(0).toISOString(),
      } as unknown as AttachmentView;
    },
    [form],
  );
  const api = useMemo<ComposerApi>(
    () => ({
      send: async (_ferret, input) => {
        const ids = input.attachmentIds ?? [];
        // A chip whose bytes are missing REFUSES, with its name: the ferret never starts without a file that was added.
        const taken: MessageBoxFile[] = ids.map(id => {
          const file = heldOf(form).get(id);
          if (file === undefined)
            // A refusal that is the box's own: said in the box, not left to the host's Start.
            throw Object.assign(
              new Error(`${names.get(`${form}/${id}`) ?? 'A file'} is gone from this page; add it again.`),
              {
                boxOwn: true,
              },
            );
          return { name: file.name, type: file.type, blob: file };
        });
        await latest.current.onSend(taken);
        for (const id of ids) {
          heldOf(form).delete(id);
          names.delete(`${form}/${id}`);
        }
        return { ferret: form, disposition: 'sent' } as unknown as SendResult;
      },
    }),
    [form],
  );
  // A chip a person takes off leaves its bytes too.
  const keep = useCallback(
    (ids: readonly string[]): void => {
      for (const id of [...heldOf(form).keys()]) if (!ids.includes(id)) heldOf(form).delete(id);
    },
    [form],
  );
  // A change of the words that did not come from this box (the host emptied or replaced them) goes into it.
  // EVERY set of words this box told the host that the host has not handed back yet, in order: typing fast tells A, then AB, before the host
  // draws A; the host's A then arrives as an echo of what was typed, never as a change from outside (which would put A back over AB).
  const told = useRef(words);
  const onTheirWay = useRef<string[]>([]);
  const [outside, setOutside] = useState({ clear: 0, restore: undefined as string | undefined });
  useEffect(() => {
    // The list first: typing "L", "Lo" and taking one back to "L" tells L, Lo, L, and the host's first L equals the LAST words told.
    const echo = onTheirWay.current.indexOf(words);
    (globalThis as { __n?: number }).__n = ((globalThis as { __n?: number }).__n ?? 0) + 1;
    if (((globalThis as { __n?: number }).__n ?? 0) < 60)
      console.log(
        `PANEL#${(globalThis as { __n?: number }).__n} words=${JSON.stringify(words.slice(-12))} told=${JSON.stringify(told.current.slice(-12))} list=${onTheirWay.current.length} echo=${echo}`,
      );
    if (echo >= 0) {
      onTheirWay.current.splice(0, echo + 1);
      return;
    }
    if (words === told.current) return;
    told.current = words;
    onTheirWay.current = [];
    setOutside(before => ({ clear: before.clear + 1, restore: words === '' ? undefined : words }));
  }, [words]);
  const typed = (text: string): void => {
    if (text === told.current) return;
    told.current = text;
    onTheirWay.current.push(text);
    onWords(text);
  };
  const box = (
    <Composer
      {...(placeholder === undefined ? {} : { placeholder })}
      api={api}
      clearSignal={outside.clear}
      detached={{
        sendLabel,
        attachable: files !== undefined,
        sendsOnlyWithModifier: true,
        allowEmpty: true,
        roomy: true,
        onHeld: keep,
        ...(blocked === undefined ? {} : { blocked }),
        ...(files === undefined ? {} : { limits: files }),
        ...(onFiles === undefined ? {} : { onFiles }),
        ...(sendFromHost === undefined ? {} : { sendFromHost }),
      }}
      disabled={busy === true}
      draftStore={store}
      enterKeyPreference="newline"
      ferretId={form}
      onDraftChange={typed}
      phoneEnterKeyPreference="newline"
      restore={outside.restore}
      uploadAttachment={uploader}
    />
  );
  return labelledBy === undefined ? box : <section aria-labelledby={labelledBy}>{box}</section>;
}
