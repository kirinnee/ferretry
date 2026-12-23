/** The `onboarding.step` panel of the "Permissions" page, made for one machine's client (drawn by the setup flow). */
import { isStepUpRefusal } from '@ferretry/app/ui';
import { endpointsClient, type PanelProps, type PluginClient } from '@ferretry/kernel/manifest';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import { OnboardingEndpoints } from '../../../contract/index.ts';
import { defaultPick, type Harness, segmentsOf } from '../agents/agents-model.ts';
import { DecideLaterButton, PassOverButton, useStuck } from '../setup-flow/decide-later.tsx';
import { WaitLine } from '../setup-flow/wait-line.tsx';
import {
  coveredBy,
  factsPending,
  plainWords,
  rowOf,
  type StandingRow,
  standingOf,
  UNREAD,
  UNREADABLE,
} from './permissions-model.ts';
import {
  FileRefused,
  FileUnanswered,
  type PermissionsFiles,
  PermissionsPage,
  type ReadFile,
  within,
} from './permissions-page.tsx';

const READ = 'GET /v1/config/file' as const;
const WRITE = 'PUT /v1/config/file' as const;

/** The daemon shows the comment of a file whose text it withholds; its issue says the same. */
const WITHHELD = /^# ‹hidden›: the text of this file is not shown because/u;

const FileSchema = z.looseObject({
  text: z.string().optional(),
  etag: z.string().optional(),
  absolutePath: z.string().optional(),
  state: z.string().optional(),
});
const WroteSchema = z.looseObject({ outcome: z.enum(['applied', 'pending']), etag: z.string().optional() });

/** The failure fields a shell client puts on what it throws (\`DaemonCallError\`): read structurally, never by class. */
const failureOf = (cause: unknown): { readonly status?: number; readonly carrier?: boolean; readonly code?: string } =>
  typeof cause === 'object' && cause !== null ? (cause as { status?: number; carrier?: boolean; code?: string }) : {};

/** An answer from the daemon that says no (not the carrier failing, not a file that moved): asking again changes nothing. */
const refusal = (cause: unknown): boolean => {
  const { status, carrier } = failureOf(cause);
  return carrier !== true && typeof status === 'number' && status >= 400 && status < 500 && status !== 409;
};

/** Why the machine said no, in a sentence: a 403 is this device, anything else keeps the machine's own words. */
const refusalWords = (cause: unknown): string =>
  isStepUpRefusal(cause)
    ? 'you did not confirm with your passkey'
    : failureOf(cause).status === 403
      ? 'this device may not change how your AI tools are set up'
      : cause instanceof Error && cause.message.trim() !== ''
        ? plainWords(cause.message)
        : 'the machine refused it';

/** The writes still out per machine client (a page left with a write out leaves it here), so every read and the closing row wait for them. */
const outBy = new WeakMap<object, Set<Promise<unknown>>>();
const outOf = (client: PluginClient): Set<Promise<unknown>> => {
  const known = outBy.get(client);
  if (known !== undefined) return known;
  const made = new Set<Promise<unknown>>();
  outBy.set(client, made);
  return made;
};
const endedFor = async (client: PluginClient): Promise<void> => {
  const out = outOf(client);
  while (out.size > 0) await Promise.allSettled([...out]);
};

const filesOf = (client: PluginClient): PermissionsFiles => ({
  ended: () => endedFor(client),
  read: async (file): Promise<ReadFile> => {
    const got = FileSchema.parse(await client.call(READ, { quiet: true, query: { path: file } }));
    const text = got.text ?? '';
    return {
      text,
      etag: got.etag ?? '',
      where: got.absolutePath ?? `config/${file}`,
      withheld: WITHHELD.test(text),
      pending: got.state === 'pending',
      invalid: got.state === 'invalid',
    };
  },
  write: (file, text, etag) => {
    const sent = sendWrite(client, file, text, etag);
    const out = outOf(client);
    out.add(sent);
    const forget = (): void => void out.delete(sent);
    sent.then(forget, forget);
    return sent;
  },
});

const sendWrite = async (
  client: PluginClient,
  file: string,
  text: string,
  etag: string,
): Promise<'applied' | 'held' | { readonly held: string }> => {
  try {
    const wrote = WroteSchema.parse(await client.call(WRITE, { body: { path: file, text, etag } }));
    if (wrote.outcome !== 'pending') return 'applied';
    return wrote.etag === undefined ? 'held' : { held: wrote.etag };
  } catch (cause) {
    if (refusal(cause)) throw new FileRefused(refusalWords(cause), isStepUpRefusal(cause));
    // A call that broke off with no answer from the machine (no status) says nothing about the file: the read after says.
    if (typeof failureOf(cause).status !== 'number' || failureOf(cause).carrier === true) throw new FileUnanswered();
    throw cause;
  }
};

/** The harnesses installed on this machine (`GET /v1/onboarding` `harnesses`), read quietly. */
const readInstalled = async (client: PluginClient): Promise<readonly Harness[]> =>
  (await endpointsClient(OnboardingEndpoints, client).view({ quiet: true })).harnesses ?? [];

/**
 * What the covered tools' files say NOW, for the closing page's row of a step left for later. A list or a file that cannot be read says
 * so: no answer is never shown as an answer.
 */
async function readStandingNow(client: PluginClient, only?: readonly string[]): Promise<StandingRow> {
  let installed: readonly Harness[];
  try {
    installed = await readInstalled(client);
  } catch {
    return UNREADABLE;
  }
  const tools = coveredBy(
    installed.map(harness => harness.key).filter(key => only === undefined || only.includes(key)),
  );
  if (tools.length === 0) return UNREADABLE;
  const files = filesOf(client);
  return rowOf(
    await Promise.all(
      tools.map(async tool => {
        try {
          return { label: tool.label, standing: standingOf(await files.read(tool.file)) };
        } catch {
          return { label: tool.label, standing: UNREAD };
        }
      }),
    ),
  );
}

/** The same read, but a daemon that never answers is said after `ms`: the row never waits for ever. */
export const readStandingWithin = (client: PluginClient, ms: number, only?: readonly string[]): Promise<StandingRow> =>
  new Promise(resolve => {
    const timer = setTimeout(() => resolve(UNREADABLE), ms);
    void readStandingNow(client, only).then(row => {
      clearTimeout(timer);
      resolve(row);
    });
  });

/** The row, after every write this client has sent has ended (landed or failed): nothing is said about a file a write is still changing. */
export const readStandingAfterWrites = async (
  client: PluginClient,
  ms: number,
  /** Only these tools: Express never names one the person was not told about. */
  only?: readonly string[],
): Promise<StandingRow> => {
  await endedFor(client);
  return readStandingWithin(client, ms, only);
};

type Installed = readonly Harness[] | 'failed' | null;

/** How soon the list is asked again while a covered tool still has no install fact (the agents page does the same, once more shortly after). */
const FACTS_RECHECK_MS = 1_500;

export function createPermissionsPanel(client: PluginClient, options: { readonly recheckMs?: number } = {}) {
  const files = filesOf(client);
  const recheckMs = options.recheckMs ?? FACTS_RECHECK_MS;
  return function PermissionsPanel({ step }: PanelProps): ReactNode {
    const [installed, setInstalled] = useState<Installed>(null);
    const [again, setAgain] = useState(0);
    /** How many reads of the list in a row failed: twice offers "Decide later". */
    const [listFailures, setListFailures] = useState(0);
    /** The panel has lifted the loading cover itself (a failed list is drawn with Try again): a page that finds nothing to ask then asks the person to pass it over. */
    const shown = useRef(false);
    const host = useRef(step);
    host.current = step;
    // biome-ignore lint/correctness/useExhaustiveDependencies: `again` is how Try again asks for the list once more.
    useEffect(() => {
      let current = true;
      within(readInstalled(client)).then(
        list => {
          if (!current) return;
          setListFailures(0);
          setInstalled(list);
        },
        () => {
          if (!current) return;
          setListFailures(count => count + 1);
          setInstalled('failed');
        },
      );
      return () => {
        current = false;
      };
    }, [again]);
    // The pick of "Which AI" (this run's memory), else the one that page ticks by default.
    const said = step?.segment.agentsOn;
    const picked = typeof said === 'string';
    // A covered tool whose install fact has not arrived and nothing picked in this run: the default pick cannot be told yet, so the
    // question is not decided (never passed over as "no tools") and the list is asked again shortly after.
    const waiting = installed !== null && installed !== 'failed' && !picked && factsPending(installed);
    const harnesses = useMemo(() => {
      if (installed === null || installed === 'failed' || waiting) return null;
      const on = picked
        ? said.split(',').filter(id => id !== '')
        : segmentsOf(defaultPick(installed), [], installed).on;
      return coveredBy(on);
    }, [installed, said, picked, waiting]);
    // biome-ignore lint/correctness/useExhaustiveDependencies: `installed` re-arms the timer after each read.
    useEffect(() => {
      if (!waiting) return;
      const timer = setTimeout(() => setAgain(count => count + 1), recheckMs);
      return () => clearTimeout(timer);
      // `installed` is a new list at every read, so each answer that still lacks the facts arms the next ask.
    }, [waiting, installed]);
    // Whenever the page is not drawn (reading the list, a failed list, facts still coming) Next is off and nothing else speaks; the
    // footer is never left as it was. The failed list is shown (ready) so Try again can be pressed.
    const holding = harnesses === null;
    const stuck = useStuck(holding, listFailures);
    // A KNOWN list with no covered tool picked has nothing to ask. A page not yet shown passes itself over; one the person is already
    // looking at (a failed read came first) says so and offers "Go on" (the frame's own pass over: never a skip of ours).
    const empty = harnesses !== null && harnesses.length === 0;
    useEffect(() => {
      if (empty && !shown.current) host.current?.notNeeded();
    }, [empty]);
    useEffect(() => {
      if (!holding) return;
      if (installed === 'failed') {
        shown.current = true;
        host.current?.ready();
      }
      host.current?.act?.({ label: 'Next', disabled: true, onClick: () => undefined });
    }, [holding, installed]);
    useEffect(() => () => host.current?.act?.(null), []);
    if (installed === 'failed')
      return (
        <p className="m-0 text-cell text-warn" role="alert" data-permissions-list-failed="">
          Could not look at which AI tools this machine has.{' '}
          <button
            type="button"
            className="fy-inline-action"
            data-permissions-retry="list"
            onClick={() => {
              setInstalled(null);
              setAgain(count => count + 1);
            }}
          >
            Try again
          </button>{' '}
          <DecideLaterButton show={stuck} />
        </p>
      );
    if (harnesses === null)
      return (
        <>
          <WaitLine mark="data-permissions-reading">Looking at how your AI tools handle permissions…</WaitLine>
          <DecideLaterButton show={stuck} />
        </>
      );
    if (empty)
      return shown.current ? (
        <p className="m-0 text-cell text-muted" data-permissions-nothing="">
          None of the AI tools you picked has a permission setting to choose. <PassOverButton />
        </p>
      ) : null;
    return <PermissionsPage step={step} harnesses={harnesses} files={files} />;
  };
}
