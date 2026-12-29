/**
 * THE KERNEL'S REQUEST KIND FOR A PLUGIN A FERRET ASKS FOR (`plugin-ask`, docs/config-files.md "A ferret asks for a plugin"): one more kind
 * on the one request card, drawn whole in the window, in the asking ferret's chat, on its item and in a list.
 *
 * - WHAT CHANGES STANDS FIRST, in the program's own words: every plugin that turns on or off (what comes along too), what it is for, and what
 *   it lets ferrets do or spend. The FERRET'S REASON stands under it, marked as its words, as plain text: no link, no mark, never above ours.
 * - THE YES is tried first; only a refusal that wants the passkey opens the one prompt, once. It carries the etag of what is drawn: when
 *   that moved, the machine changes nothing and the card reads again.
 * - THE RESTART IS THE PERSON'S. An allowed plugin starts with the next restart, so the same card then offers it, and Later.
 * - AN ASK THAT LEFT BY ITSELF says why on the card that still shows it.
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
import { useMemo, useState } from 'react';
import { z } from 'zod';
import { type PluginAskView, PluginAsksChanged, PluginAsksViewSchema } from '../../contract/index.ts';
import { type KernelClient, reasonOf } from '../lib/client.ts';
import { NOT_CONFIRMED } from '../config-files/held-change-request.tsx';
import { purposeOf } from './lib/purposes.ts';
import { restartRefusal, titleList } from './lib/switch.ts';

/** The shell's passkey prompt for one yes: `true` once the person confirmed. */
type AskPasskey = (act: string) => Promise<boolean>;

const asked = (ask: PluginAskView): readonly PluginAskView['plugins'][number][] =>
  ask.plugins.filter(plugin => plugin.with === undefined);
const same = (id: string): string => id;
const titlesOf = (plugins: readonly PluginAskView['plugins'][number][]): string =>
  titleList(
    plugins.map(plugin => plugin.title),
    same,
  );

/** The question over the card: "Turn on Board?", or the restart it still takes. */
export const pluginAskTitle = (ask: PluginAskView): string =>
  ask.phase === 'restart'
    ? `Restart to ${ask.to === 'on' ? 'start' : 'stop'} ${titlesOf(asked(ask))}?`
    : `Turn ${ask.to} ${titlesOf(asked(ask))}?`;

/** The words of the yes. */
export const pluginYesWords = (ask: PluginAskView): string => `Turn ${ask.to} ${titlesOf(asked(ask))}`;

const StepUpBodySchema = z.looseObject({ code: z.literal('grant_step_up_required') });
type Sent =
  | { readonly kind: 'done' }
  | { readonly kind: 'step-up' }
  | { readonly kind: 'failed'; readonly sentence: string };

async function send(client: KernelClient, ask: PluginAskView, answer: 'yes' | 'no' | 'later'): Promise<Sent> {
  try {
    await client.call('POST /v1/plugins/asks/answer', { body: { id: ask.id, etag: ask.etag, answer } });
    return { kind: 'done' };
  } catch (cause) {
    return StepUpBodySchema.safeParse((cause as { readonly body?: unknown } | null)?.body).success
      ? { kind: 'step-up' }
      : { kind: 'failed', sentence: reasonOf(cause) };
  }
}

/** Every plugin that changes, and what each one means. */
function Changes({ ask }: { readonly ask: PluginAskView }) {
  return (
    <ul className="m-0 flex list-none flex-col gap-2 p-0" data-plugin-ask-changes="">
      {ask.plugins.map(plugin => {
        const purpose = purposeOf(plugin.id);
        return (
          <li key={plugin.id} className="flex min-w-0 flex-col gap-0.5" data-plugin-ask-plugin={plugin.id}>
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
              <span className="break-words text-cell leading-base text-fg" data-plugin-ask-brings="">
                {plugin.brings}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

type Doing =
  | { readonly status: 'idle' }
  | { readonly status: 'busy'; readonly act: 'yes' | 'no' | 'later' | 'restart' }
  | { readonly status: 'done'; readonly says: string }
  | { readonly status: 'failed'; readonly sentence: string };

/** One ask, from the question to the restart. */
export function PluginAskCard({
  client,
  ask,
  askPasskey,
  onDone,
  onRefresh,
}: {
  readonly client: KernelClient;
  readonly ask: PluginAskView;
  readonly askPasskey?: AskPasskey;
  readonly onDone: () => void;
  readonly onRefresh: () => void;
}) {
  const [doing, setDoing] = useState<Doing>({ status: 'idle' });
  const busy = doing.status === 'busy';
  const failed = (sentence: string): void => {
    setDoing({ status: 'failed', sentence });
    onRefresh();
  };
  const yes = async (): Promise<void> => {
    setDoing({ status: 'busy', act: 'yes' });
    let sent = await send(client, ask, 'yes');
    if (sent.kind === 'step-up') {
      if (askPasskey === undefined || !(await askPasskey(`turn ${ask.to} ${titlesOf(ask.plugins)}`)))
        return failed(NOT_CONFIRMED);
      sent = await send(client, ask, 'yes');
    }
    if (sent.kind !== 'done') return failed(sent.kind === 'failed' ? sent.sentence : NOT_CONFIRMED);
    // The same card goes on with the restart it takes (or leaves, when it takes none): the machine's list says which.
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
  const left = ask.phase === 'gone' ? (ask.says ?? 'This was decided already.') : undefined;
  const ended = doing.status === 'done' ? doing.says : left;
  if (ended !== undefined)
    return (
      <p
        className="m-0 break-words text-ui font-semibold leading-base text-fg"
        role="status"
        data-plugin-ask-ended={ask.phase}
      >
        {ended}
      </p>
    );
  const says =
    doing.status === 'failed' ? (
      <span role="alert" className="min-w-0 break-words text-cell leading-base text-err" data-plugin-ask-failed="">
        {doing.sentence}
      </span>
    ) : null;
  if (ask.phase === 'restart')
    return (
      <section className="flex min-w-0 flex-col gap-3" data-plugin-ask={ask.id} data-plugin-ask-phase="restart">
        <p className="m-0 break-words text-ui leading-base text-fg">
          Allowed. {titlesOf(ask.plugins)} {ask.plugins.length === 1 ? 'turns' : 'turn'} {ask.to} when this machine’s
          Ferretry restarts.
        </p>
        <p className="m-0 break-words text-cell leading-base text-fg-muted">{RESTART_AND_FERRETS}</p>
        <RequestButtons says={says}>
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="primary"
              className="min-h-[44px]"
              data-plugin-ask-restart=""
              disabled={busy}
              onClick={() => void restart()}
            >
              {busy && doing.act === 'restart' ? 'Restarting…' : 'Restart now'}
            </Button>
            <Button
              type="button"
              className="min-h-[44px]"
              data-plugin-ask-later=""
              disabled={busy}
              onClick={() => void answer('later', 'It takes hold with the next restart.')}
            >
              With the next restart
            </Button>
          </span>
        </RequestButtons>
      </section>
    );
  const who = ask.ferretName ?? 'A ferret';
  return (
    <section className="flex min-w-0 flex-col gap-3" data-plugin-ask={ask.id} data-plugin-ask-phase="open">
      <p className="m-0 break-words text-cell leading-base text-fg-muted" data-plugin-ask-asked="">
        Asked by {ask.ferretName ?? 'a ferret'}
      </p>
      <Changes ask={ask} />
      <p className="m-0 break-words text-cell leading-base text-fg-muted">
        It takes hold after a restart, which you start yourself.
      </p>
      <figure className="m-0 flex min-w-0 flex-col gap-0.5 border-l-2 border-border pl-3" data-plugin-ask-why="">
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
                data-plugin-ask-yes=""
                disabled={busy}
                onClick={() => void yes()}
              >
                {busy && doing.act === 'yes' ? 'Allowing…' : pluginYesWords(ask)}
              </Button>
            )}
            <Button
              type="button"
              className="min-h-[44px]"
              data-plugin-ask-no=""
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

export function pluginAskCard(client: KernelClient, ask: PluginAskView, askPasskey?: AskPasskey): RequestCard {
  return {
    key: `plugin-ask:${ask.id}`,
    // Allowed: its item has ended, only the restart is left to say.
    ...(ask.ask === undefined || ask.phase !== 'open' ? {} : { ask: ask.ask }),
    pending: ask.phase !== 'gone',
    // No field, no value, no code: it may be drawn whole anywhere.
    anywhere: true,
    from: ask.ferret,
    version: ask.etag,
    rank: 1,
    raisedAt: ask.raisedAt,
    title: pluginAskTitle(ask),
    leaveAfterMs: DECIDED_STAYS_MS,
    render: ({ onDone, onRefresh }) => (
      <PluginAskCard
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
export function pluginAskKind(client: KernelClient, askPasskey?: AskPasskey): RequestKind {
  return {
    list: async () => {
      try {
        const { asks } = PluginAsksViewSchema.parse(await client.call('GET /v1/plugins/asks', {}));
        return asks.map(ask => pluginAskCard(client, ask, askPasskey));
      } catch (cause) {
        if ((cause as { readonly status?: unknown } | null)?.status === 404) return [];
        throw cause;
      }
    },
    subscribe: changed => client.subscribe?.(PluginAsksChanged, changed) ?? (() => undefined),
  };
}

/** Mounted once per paired machine (`shell.background`): gives that machine's plugin asks to the Requests window. Draws nothing. */
export function PluginAskSource({ daemon, client }: BackgroundViewProps) {
  const prompt = usePasskeyAsk();
  const askPasskey = useMemo<AskPasskey | undefined>(
    () =>
      prompt === undefined
        ? undefined
        : // A prompt that broke confirmed nothing: the card says so and stays usable.
          async act => await prompt(daemon, { actId: 'loosen-config', act }).catch(() => false),
    [prompt, daemon],
  );
  const kind = useMemo(() => pluginAskKind(client, askPasskey), [client, askPasskey]);
  useRegisterRequestKind(daemon, 'plugin-ask', kind, 'POST /v1/plugins/asks/answer');
  return null;
}
