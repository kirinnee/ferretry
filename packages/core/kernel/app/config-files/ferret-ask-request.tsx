/**
 * THE KERNEL'S REQUEST KIND FOR WHAT A FERRET ASKS FOR (`ferret-ask`, docs/config-files.md "A ferret asks for a plugin or a setting"): one
 * more kind on the one request card, drawn whole in the window, in the asking ferret's chat, on its item and in a list.
 *
 * - WHAT CHANGES STANDS FIRST, in the program's own words: every plugin that turns on or off (what comes along too), what it is for, and what
 *   it lets ferrets do or spend; of settings, every line with what it says now and what it would say. The FERRET'S REASON stands under it, marked as its words, as plain text: no link, no mark, never above ours.
 * - THE YES is tried first; only a refusal that wants the passkey opens the one prompt, once. It carries the etag of what is drawn: when
 *   that moved, the machine changes nothing and the card reads again.
 * - THE RESTART IS THE PERSON'S. An allowed plugin starts with the next restart, so the same card then offers it, and Later.
 * - AN ASK THAT LEFT BY ITSELF says why on the card that still shows it.
 * - AFTER A YES the card says "Changed" with Undo for the seconds the daemon says are left (it holds the deadline and the earlier text; this
 *   page only draws the count). What can blind the app goes back by itself unless Keep is pressed; an Undo that allows more asks for the passkey.
 */
import {
  type BackgroundViewProps,
  RequestButtons,
  type RequestCard,
  type RequestKind,
  usePasskeyAsk,
  useRegisterRequestKind,
} from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import { RESTART_AND_FERRETS } from '@ferretry/std';
import { useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import {
  changeWords,
  type FerretAskView,
  FerretAsksChanged,
  FerretAsksViewSchema,
  FerretUndoAnswerSchema,
} from '../../contract/index.ts';
import { type KernelClient, reasonOf } from '../lib/client.ts';
import { purposeOf } from '../plugins/lib/purposes.ts';
import { restartRefusal, titleList } from '../plugins/lib/switch.ts';
import { NOT_CONFIRMED } from './held-change-request.tsx';

/** The shell's passkey prompt for one yes (bound to `subject` when the machine named one): `true` once the person confirmed. */
type AskPasskey = (act: string, subject?: string) => Promise<boolean>;

type AskedPlugin = NonNullable<FerretAskView['plugins']>[number];
type AskedFile = NonNullable<FerretAskView['files']>[number];
const pluginsOf = (ask: FerretAskView): readonly AskedPlugin[] => ask.plugins ?? [];
const asked = (ask: FerretAskView): readonly AskedPlugin[] =>
  pluginsOf(ask).filter(plugin => plugin.with === undefined);
const same = (id: string): string => id;
const titlesOf = (plugins: readonly AskedPlugin[]): string =>
  titleList(
    plugins.map(plugin => plugin.title),
    same,
  );

/** What a yes does, in a few words: "Turn on Board", "Change Limits for ferrets". */
const ferretAskAct = (ask: FerretAskView): string =>
  ask.plugins !== undefined ? `Turn ${ask.to ?? 'on'} ${titlesOf(asked(ask))}` : changeWords(ask.names ?? []);

/** The question over the card: "Turn on Board?", "Change Limits for ferrets?", or the restart it still takes; after a yes, what was changed. */
export const ferretAskTitle = (ask: FerretAskView): string =>
  ask.phase === 'gone' && ask.undo !== undefined
    ? ask.plugins === undefined
      ? `Changed ${titleList(ask.names ?? [], same)}`
      : `Turned ${ask.to ?? 'on'} ${titlesOf(ask.plugins)}`
    : ask.phase === 'restart'
      ? `Restart to ${ask.to === 'on' ? 'start' : 'stop'} ${titlesOf(asked(ask))}?`
      : `${ferretAskAct(ask)}?`;

const StepUpBodySchema = z.looseObject({
  code: z.literal('grant_step_up_required'),
  demand: z.looseObject({ subject: z.string().min(1).optional() }).optional(),
});
type Sent =
  | { readonly kind: 'done' }
  | { readonly kind: 'step-up'; readonly subject?: string }
  | { readonly kind: 'failed'; readonly sentence: string };

async function send(client: KernelClient, ask: FerretAskView, answer: 'yes' | 'no' | 'later'): Promise<Sent> {
  try {
    await client.call('POST /v1/config/asks/answer', { body: { id: ask.id, etag: ask.etag, answer } });
    return { kind: 'done' };
  } catch (cause) {
    const demand = StepUpBodySchema.safeParse((cause as { readonly body?: unknown } | null)?.body);
    if (!demand.success) return { kind: 'failed', sentence: reasonOf(cause) };
    const subject = demand.data.demand?.subject;
    return { kind: 'step-up', ...(subject === undefined ? {} : { subject }) };
  }
}

type Pressed =
  | { readonly kind: 'done'; readonly says: string }
  | { readonly kind: 'step-up'; readonly subject?: string }
  | { readonly kind: 'failed'; readonly sentence: string };

/** The press of Undo or Keep on a change that was allowed. */
async function sendUndo(
  client: KernelClient,
  ask: FerretAskView,
  etag: string,
  answer: 'undo' | 'keep',
): Promise<Pressed> {
  try {
    const said = await client.call('POST /v1/config/asks/undo', { body: { id: ask.id, etag, answer } });
    const parsed = FerretUndoAnswerSchema.safeParse(said);
    return { kind: 'done', says: parsed.success ? parsed.data.says : 'Done.' };
  } catch (cause) {
    const demand = StepUpBodySchema.safeParse((cause as { readonly body?: unknown } | null)?.body);
    if (!demand.success) return { kind: 'failed', sentence: reasonOf(cause) };
    const subject = demand.data.demand?.subject;
    return { kind: 'step-up', ...(subject === undefined ? {} : { subject }) };
  }
}

/** The page's own count of the seconds the daemon said were left when it sent this: it only draws, the daemon ends it. */
function useSecondsLeft(leftMs: number, onOut: () => void): number {
  const [now, setNow] = useState(() => Date.now());
  const endsAt = useMemo(() => Date.now() + leftMs, [leftMs]);
  const out = useRef(onOut);
  out.current = onOut;
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);
  const left = Math.min(leftMs, Math.max(0, endsAt - now));
  const over = left === 0;
  useEffect(() => {
    // Out on this page: the daemon is asked what became of it (it may need a moment more, so it is asked again).
    if (!over) return;
    out.current();
    const again = setInterval(() => out.current(), 1_000);
    return () => clearInterval(again);
  }, [over]);
  return Math.ceil(left / 1000);
}

/** The seconds in which what was allowed can be taken back, and the presses; nothing when there is nothing to take back. */
function UndoLine(props: {
  readonly client: KernelClient;
  readonly ask: FerretAskView;
  /** The line as the machine last drew it: kept while a press is on its way, though the machine has read its list again since. */
  readonly undo: NonNullable<FerretAskView['undo']> | undefined;
  readonly pressing: Doing;
  readonly setPressing: (next: Doing) => void;
  readonly askPasskey?: AskPasskey;
  readonly onDone: () => void;
  readonly onRefresh: () => void;
}) {
  return props.undo === undefined ? null : <UndoLineLive {...props} undo={props.undo} />;
}

function UndoLineLive({
  client,
  ask,
  askPasskey,
  onDone,
  onRefresh,
  undo,
  pressing: doing,
  setPressing: setDoing,
}: {
  readonly client: KernelClient;
  readonly ask: FerretAskView;
  readonly pressing: Doing;
  readonly setPressing: (next: Doing) => void;
  readonly askPasskey?: AskPasskey;
  readonly onDone: () => void;
  readonly onRefresh: () => void;
  readonly undo: NonNullable<FerretAskView['undo']>;
}) {
  const seconds = useSecondsLeft(undo.leftMs, onRefresh);
  const press = async (answer: 'undo' | 'keep'): Promise<void> => {
    setDoing({ status: 'busy', act: 'yes' });
    let sent = await sendUndo(client, ask, undo.etag, answer);
    if (sent.kind === 'step-up') {
      if (askPasskey === undefined || !(await askPasskey('put it back', sent.subject))) {
        setDoing({ status: 'failed', sentence: NOT_CONFIRMED });
        return onRefresh();
      }
      sent = await sendUndo(client, ask, undo.etag, answer);
    }
    if (sent.kind === 'done') {
      setDoing({ status: 'done', says: sent.says });
      return onDone();
    }
    setDoing({ status: 'failed', sentence: sent.kind === 'failed' ? sent.sentence : NOT_CONFIRMED });
    onRefresh();
  };
  if (doing.status === 'done')
    return (
      <p className="m-0 break-words text-ui font-semibold leading-base text-fg" role="status" data-ferret-undo-done="">
        {doing.says}
      </p>
    );
  const busy = doing.status === 'busy';
  const says =
    doing.status === 'failed' ? (
      <span role="alert" className="min-w-0 break-words text-cell leading-base text-err" data-ferret-ask-failed="">
        {doing.sentence}
      </span>
    ) : null;
  // The machine has ended the Undo (its seconds are out and nothing holds it): what the press said stands alone, without buttons that cannot work.
  if (ask.undo === undefined && says !== null)
    return (
      <p className="m-0 break-words text-ui leading-base text-fg" data-ferret-undo-over="">
        {says}
      </p>
    );
  return (
    <div className="flex min-w-0 flex-col gap-2" data-ferret-undo={undo.kind}>
      <p className="m-0 break-words text-ui font-semibold leading-base text-fg" data-ferret-undo-line="">
        {seconds === 0
          ? busy
            ? 'Putting it back: waiting for your passkey.'
            : 'Changed. The time to take it back is over.'
          : undo.kind === 'return'
            ? `Changed. How the app looks goes back by itself in ${String(seconds)} s unless you keep it.`
            : `Changed. You can undo it for ${String(seconds)} s.`}
      </p>
      <p className="m-0 break-words text-cell leading-base text-fg-muted" data-ferret-undo-words="">
        {undo.words}
      </p>
      <div className="flex min-w-0 flex-col gap-2" data-ferret-undo-foot="">
        {/* The way back is there at once, whatever was seen: it lets nothing through, and its seconds run. */}
        <RequestButtons says={says}>
          {look => (
            <span className="flex min-w-0 flex-wrap items-center gap-2">
              {undo.kind === 'return'
                ? (look ?? (
                    <Button
                      type="button"
                      variant="primary"
                      className="min-h-[44px]"
                      data-ferret-undo-keep=""
                      disabled={busy}
                      onClick={() => void press('keep')}
                    >
                      Keep
                    </Button>
                  ))
                : null}
              <Button
                type="button"
                className="min-h-[44px]"
                data-ferret-undo-press=""
                data-request-at-once=""
                disabled={busy}
                onClick={() => void press('undo')}
              >
                {busy
                  ? 'Putting back…'
                  : undo.passkey
                    ? 'Undo (asks for your passkey)'
                    : undo.kind === 'return'
                      ? 'Undo now'
                      : 'Undo'}
              </Button>
            </span>
          )}
        </RequestButtons>
      </div>
    </div>
  );
}

/** Longer than this, or on several lines, a value stands in a frame of its own. */
const SHORT_VALUE = 40;

/**
 * A setting's value, and what it comes to where the value alone does not say it. The value is a ferret's text: always in its own letters, and in a frame
 * once it could make a line of its own, so nothing in it reads like a line of this request.
 */
function SettingSays({
  when,
  written,
  holds,
  none,
}: {
  readonly when: string;
  readonly written: string | undefined;
  readonly holds: string | undefined;
  readonly none: string;
}) {
  const value = written ?? holds;
  const framed = value !== undefined && (value.length > SHORT_VALUE || /[\n\r\u0085\u2028\u2029]/u.test(value));
  const inItsLetters = (
    <span
      className={`font-mono ${framed ? 'my-1 block border-l-2 border-border-strong pl-2' : ''}`}
      data-ferret-ask-value={framed ? 'framed' : ''}
    >
      {value}
    </span>
  );
  if (written === undefined)
    return (
      <>
        {`${when}: ${holds === undefined ? none : `${none}, Ferretry uses ${framed ? '' : holds}`}`}
        {framed ? inItsLetters : null}
      </>
    );
  return (
    <>
      {when}: {inItsLetters}
      {holds === undefined ? '' : framed ? `That is ${holds}` : `, that is ${holds}`}
    </>
  );
}

/** Every setting that changes, file by file: what it loosens in the machine's words, then each line as it is and as it would be. */
function SettingChanges({ files }: { readonly files: readonly AskedFile[] }) {
  return (
    <ul className="m-0 flex list-none flex-col gap-3 p-0" data-ferret-ask-changes="">
      {files.map(file => (
        <li key={file.path} className="flex min-w-0 flex-col gap-1" data-ferret-ask-file={file.path}>
          <span className="break-words text-ui font-semibold leading-base text-fg">{file.title}</span>
          <span className="break-all font-mono text-cell leading-base text-fg-muted">
            {file.path}
            {file.isNew ? ' (new)' : ''}
          </span>
          {file.note === undefined ? null : (
            <span className="break-words text-cell leading-base text-fg" data-ferret-ask-note="">
              {file.note}
            </span>
          )}
          {file.loosens.map(sentence => (
            <span key={sentence} className="break-words text-cell leading-base text-fg" data-ferret-ask-loosens="">
              This allows more: {sentence}
            </span>
          ))}
          <dl className="m-0 flex min-w-0 flex-col gap-2">
            {file.lines.map(line => (
              <div key={line.key} className="flex min-w-0 flex-col gap-0.5" data-ferret-ask-line="">
                <dt className="break-words text-cell font-semibold leading-base text-fg">
                  {line.name ?? line.key}
                  {line.name === undefined ? null : (
                    <span className="block break-all font-mono text-micro font-normal text-fg-muted">{line.key}</span>
                  )}
                </dt>
                <dd className="m-0 whitespace-pre-wrap break-words text-cell leading-base text-fg-muted">
                  <SettingSays when="Now" written={line.from} holds={line.fromHolds} none="not set" />
                </dd>
                <dd className="m-0 whitespace-pre-wrap break-words text-cell leading-base text-fg">
                  <SettingSays when="After your yes" written={line.to} holds={line.toHolds} none="not set any more" />
                </dd>
              </div>
            ))}
          </dl>
        </li>
      ))}
    </ul>
  );
}

/** Every plugin that changes, and what each one means. */
function PluginChanges({ ask }: { readonly ask: FerretAskView }) {
  return (
    <ul className="m-0 flex list-none flex-col gap-2 p-0" data-ferret-ask-changes="">
      {pluginsOf(ask).map(plugin => {
        const purpose = purposeOf(plugin.id);
        return (
          <li key={plugin.id} className="flex min-w-0 flex-col gap-0.5" data-ferret-ask-plugin={plugin.id}>
            <span className="break-words text-ui font-semibold leading-base text-fg">
              {plugin.title}: {ask.to === 'on' ? 'off now, on after your yes' : 'on now, off after your yes'}
            </span>
            {plugin.with === undefined ? null : (
              <span className="break-words text-cell leading-base text-fg">
                {ask.to === 'on' ? `${plugin.with} needs it.` : `It needs ${plugin.with}.`}
              </span>
            )}
            {purpose === undefined ? null : (
              <span className="break-words text-cell leading-base text-fg-muted">{purpose}</span>
            )}
            {plugin.brings === undefined ? null : (
              <span className="break-words text-cell leading-base text-fg" data-ferret-ask-brings="">
                {plugin.brings}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** The words of the passkey prompt: every plugin by name, what comes along too. */
const passkeyAct = (ask: FerretAskView): string =>
  ask.plugins === undefined
    ? changeWords(ask.names ?? []).replace(/^C/u, 'c')
    : `turn ${ask.to ?? 'on'} ${titlesOf(ask.plugins)}`;

type Doing =
  | { readonly status: 'idle' }
  | { readonly status: 'busy'; readonly act: 'yes' | 'no' | 'later' | 'restart' }
  | { readonly status: 'done'; readonly says: string }
  | { readonly status: 'failed'; readonly sentence: string };

/** One ask, from the question to the restart. */
export function FerretAskCard({
  client,
  ask,
  askPasskey,
  onDone,
  onRefresh,
}: {
  readonly client: KernelClient;
  readonly ask: FerretAskView;
  readonly askPasskey?: AskPasskey;
  readonly onDone: () => void;
  readonly onRefresh: () => void;
}) {
  const [doing, setDoing] = useState<Doing>({ status: 'idle' });
  // A press of Undo or Keep, and the line it is about, live here: the machine's list is read again meanwhile (a passkey takes its time), and
  // the line must stay under the press, and say how it ended, however the list moved.
  const [pressing, setPressing] = useState<Doing>({ status: 'idle' });
  const seen = useRef(ask.undo);
  if (ask.undo !== undefined) seen.current = ask.undo;
  const undo = ask.undo ?? (pressing.status === 'idle' ? undefined : seen.current);
  const busy = doing.status === 'busy';
  const failed = (sentence: string): void => {
    setDoing({ status: 'failed', sentence });
    onRefresh();
  };
  const yes = async (): Promise<void> => {
    setDoing({ status: 'busy', act: 'yes' });
    let sent = await send(client, ask, 'yes');
    if (sent.kind === 'step-up') {
      if (askPasskey === undefined || !(await askPasskey(passkeyAct(ask), sent.subject))) return failed(NOT_CONFIRMED);
      sent = await send(client, ask, 'yes');
    }
    if (sent.kind !== 'done') return failed(sent.kind === 'failed' ? sent.sentence : NOT_CONFIRMED);
    // The same card goes on: with the Undo line, the restart it takes, or what became of it. The machine's list says which.
    setDoing({ status: 'idle' });
    onRefresh();
  };
  const answer = async (act: 'no' | 'later', says: string): Promise<void> => {
    setDoing({ status: 'busy', act });
    const sent = await send(client, ask, act);
    if (sent.kind !== 'done') return failed(sent.kind === 'failed' ? sent.sentence : NOT_CONFIRMED);
    setDoing({ status: 'done', says });
    onDone();
  };
  const restart = async (): Promise<void> => {
    setDoing({ status: 'busy', act: 'restart' });
    try {
      await client.call('POST /v1/daemon/restart');
      setDoing({ status: 'done', says: 'Restarting. This machine is back in a moment.' });
      onDone();
    } catch (failure) {
      failed(restartRefusal(failure));
    }
  };
  // Decided on another device, or gone by itself: said here for a moment, then the window goes its way (never over a newer request).
  const taking = ask.phase === 'gone' && undo !== undefined && doing.status === 'idle';
  const over = ask.phase === 'gone' && undo === undefined && doing.status === 'idle';
  useEffect(() => {
    if (over) onDone();
  }, [over, onDone]);
  const left = ask.phase === 'gone' ? (ask.says ?? 'This was decided already.') : undefined;
  const ended = doing.status === 'done' ? doing.says : left;
  if (taking)
    return (
      <section className="flex min-w-0 flex-col gap-3" data-ferret-ask={ask.id} data-ferret-ask-phase="changed">
        <UndoLine
          client={client}
          ask={ask}
          undo={undo}
          pressing={pressing}
          setPressing={setPressing}
          {...(askPasskey === undefined ? {} : { askPasskey })}
          onDone={onDone}
          onRefresh={onRefresh}
        />
      </section>
    );
  if (ended !== undefined)
    return (
      <p
        className="m-0 break-words text-ui font-semibold leading-base text-fg"
        role="status"
        data-ferret-ask-ended={ask.phase}
      >
        {ended}
      </p>
    );
  const says =
    doing.status === 'failed' ? (
      <span role="alert" className="min-w-0 break-words text-cell leading-base text-err" data-ferret-ask-failed="">
        {doing.sentence}
      </span>
    ) : null;
  if (ask.phase === 'restart')
    return (
      <section className="flex min-w-0 flex-col gap-3" data-ferret-ask={ask.id} data-ferret-ask-phase="restart">
        <UndoLine
          client={client}
          ask={ask}
          undo={undo}
          pressing={pressing}
          setPressing={setPressing}
          {...(askPasskey === undefined ? {} : { askPasskey })}
          onDone={onDone}
          onRefresh={onRefresh}
        />
        <p className="m-0 break-words text-ui leading-base text-fg">
          Allowed. {titlesOf(pluginsOf(ask))} {pluginsOf(ask).length === 1 ? 'turns' : 'turn'} {ask.to} when this
          machine’s Ferretry restarts.
        </p>
        <div className="flex min-w-0 flex-col gap-1 text-cell leading-base text-fg-muted">
          <p className="m-0 break-words">A restart takes a moment. Some ferrets can lose the turn they are in.</p>
          <details data-ferret-ask-which="">
            <summary className="cursor-pointer py-1">Which ferrets?</summary>
            <p className="m-0 break-words">{RESTART_AND_FERRETS}</p>
          </details>
        </div>
        <RequestButtons says={says}>
          {look => (
            <span className="flex min-w-0 flex-wrap items-center gap-2">
              {look ?? (
                <Button
                  type="button"
                  variant="primary"
                  className="min-h-[44px]"
                  data-ferret-ask-restart=""
                  disabled={busy}
                  onClick={() => void restart()}
                >
                  {busy && doing.act === 'restart' ? 'Restarting…' : 'Restart now'}
                </Button>
              )}
              <Button
                type="button"
                className="min-h-[44px]"
                data-ferret-ask-later=""
                data-request-at-once=""
                disabled={busy}
                onClick={() => void answer('later', 'It takes hold with the next restart.')}
              >
                With the next restart
              </Button>
            </span>
          )}
        </RequestButtons>
      </section>
    );
  const who = ask.ferretName ?? 'A ferret';
  return (
    <section className="flex min-w-0 flex-col gap-3" data-ferret-ask={ask.id} data-ferret-ask-phase="open">
      <p className="m-0 break-words text-cell leading-base text-fg-muted" data-ferret-ask-asked="">
        Asked by {ask.ferretName ?? 'a ferret'}
      </p>
      {ask.files === undefined ? <PluginChanges ask={ask} /> : <SettingChanges files={ask.files} />}
      <p className="m-0 break-words text-cell leading-base text-fg-muted">
        {ask.files === undefined
          ? 'It takes hold after a restart, which you start yourself.'
          : 'It changes as soon as you allow it. Some settings reach a running ferret only when it restarts.'}
      </p>
      <figure className="m-0 flex min-w-0 flex-col gap-0.5 border-l-2 border-border pl-3" data-ferret-ask-why="">
        <figcaption className="text-cell leading-base text-fg-muted">{who} says why:</figcaption>
        <blockquote className="m-0 break-words text-cell leading-base text-fg">{ask.why}</blockquote>
      </figure>
      <RequestButtons says={says}>
        {look => (
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            {look ?? (
              <Button
                type="button"
                variant="primary"
                className="min-h-[44px]"
                data-ferret-ask-yes=""
                disabled={busy}
                onClick={() => void yes()}
              >
                {busy && doing.act === 'yes' ? 'Allowing…' : ferretAskAct(ask)}
              </Button>
            )}
            <Button
              type="button"
              className="min-h-[44px]"
              data-ferret-ask-no=""
              data-request-at-once=""
              disabled={busy}
              onClick={() => void answer('no', 'Refused. Everything stays as it is.')}
            >
              {busy && doing.act === 'no' ? 'Saying no…' : 'No'}
            </Button>
          </span>
        )}
      </RequestButtons>
    </section>
  );
}

/** How long the card says what was decided before the window closes by itself. */
const DECIDED_STAYS_MS = 3_000;
/** The same for one that left by itself: its reason is news to the person. */
const REASON_STAYS_MS = 8_000;

function ferretAskCard(client: KernelClient, ask: FerretAskView, askPasskey?: AskPasskey): RequestCard {
  return {
    key: `ferret-ask:${ask.id}`,
    // Allowed: its item has ended, only the restart is left to say, and the seconds of the Undo: they keep the card where the yes was pressed.
    ...(ask.ask === undefined || (ask.phase !== 'open' && ask.undo === undefined) ? {} : { ask: ask.ask }),
    ...(ask.undo === undefined ? {} : { afterwards: true as const }),
    pending: ask.phase !== 'gone',
    // No field, no value, no code: it may be drawn whole anywhere.
    anywhere: true,
    from: ask.ferret,
    version: ask.etag,
    raisedAt: ask.raisedAt,
    title: ferretAskTitle(ask),
    leaveAfterMs: ask.phase === 'gone' ? Math.max(REASON_STAYS_MS, (ask.undo?.leftMs ?? 0) + 2_000) : DECIDED_STAYS_MS,
    render: ({ onDone, onRefresh }) => (
      <FerretAskCard
        client={client}
        ask={ask}
        {...(askPasskey === undefined ? {} : { askPasskey })}
        onDone={onDone}
        onRefresh={onRefresh}
      />
    ),
  };
}

/** The kind over one machine's client. A machine that does not know the route yet has none (it answers 404). */
export function ferretAskKind(client: KernelClient, askPasskey?: AskPasskey): RequestKind {
  return {
    list: async () => {
      try {
        const { asks } = FerretAsksViewSchema.parse(await client.call('GET /v1/config/asks', {}));
        return asks.map(ask => ferretAskCard(client, ask, askPasskey));
      } catch (cause) {
        if ((cause as { readonly status?: unknown } | null)?.status === 404) return [];
        throw cause;
      }
    },
    subscribe: changed => client.subscribe?.(FerretAsksChanged, changed) ?? (() => undefined),
  };
}

/** Mounted once per paired machine (`shell.background`): gives what that machine's ferrets ask for to the Requests window. Draws nothing. */
export function FerretAskSource({ daemon, client }: BackgroundViewProps) {
  const prompt = usePasskeyAsk();
  const askPasskey = useMemo<AskPasskey | undefined>(
    () =>
      prompt === undefined
        ? undefined
        : // A prompt that broke confirmed nothing: the card says so and stays usable.
          async (act, subject) =>
            await prompt(daemon, {
              actId: 'loosen-config',
              act,
              ...(subject === undefined ? {} : { subject }),
            }).catch(() => false),
    [prompt, daemon],
  );
  const kind = useMemo(() => ferretAskKind(client, askPasskey), [client, askPasskey]);
  useRegisterRequestKind(daemon, 'ferret-ask', kind, 'POST /v1/config/asks/answer');
  return null;
}
