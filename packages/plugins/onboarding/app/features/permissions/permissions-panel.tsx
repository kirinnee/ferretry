/** The `onboarding.step` panel of the "Permissions" page, made for one machine's client (drawn by the setup flow). */
import { isStepUpRefusal } from '@ferretry/app/ui';
import { endpointsClient, type PanelProps, type PluginClient } from '@ferretry/kernel/manifest';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import { OnboardingEndpoints } from '../../../contract/index.ts';
import { defaultPick, type Harness, segmentsOf } from '../agents/agents-model.ts';
import { DecideLaterButton, useStuck } from '../setup-flow/decide-later.tsx';
import { WaitLine } from '../setup-flow/wait-line.tsx';
import {
  coveredBy,
  factsPending,
  rowOf,
  type StandingRow,
  standingOf,
  UNREAD,
  UNREADABLE,
} from './permissions-model.ts';
import { FileRefused, type PermissionsFiles, PermissionsPage, type ReadFile, within } from './permissions-page.tsx';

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
const WroteSchema = z.looseObject({ outcome: z.enum(['applied', 'pending']) });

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
        ? cause.message
        : 'the machine refused it';

export const filesOf = (client: PluginClient): PermissionsFiles => ({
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
  write: async (file, text, etag) => {
    try {
      return WroteSchema.parse(await client.call(WRITE, { body: { path: file, text, etag } })).outcome === 'pending'
        ? 'held'
        : 'applied';
    } catch (cause) {
      if (refusal(cause)) throw new FileRefused(refusalWords(cause), isStepUpRefusal(cause));
      throw cause;
    }
  },
});

/** The harnesses installed on this machine (`GET /v1/onboarding` `harnesses`), read quietly. */
const readInstalled = async (client: PluginClient): Promise<readonly Harness[]> =>
  (await endpointsClient(OnboardingEndpoints, client).view({ quiet: true })).harnesses ?? [];

/**
 * What the covered tools' files say NOW, for the closing page's row of a step left for later. A list or a file that cannot be read says
 * so: no answer is never shown as an answer.
 */
async function readStandingNow(client: PluginClient): Promise<StandingRow> {
  let installed: readonly Harness[];
  try {
    installed = await readInstalled(client);
  } catch {
    return UNREADABLE;
  }
  const tools = coveredBy(installed.map(harness => harness.key));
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
export const readStandingWithin = (client: PluginClient, ms: number): Promise<StandingRow> =>
  new Promise(resolve => {
    const timer = setTimeout(() => resolve(UNREADABLE), ms);
    void readStandingNow(client).then(row => {
      clearTimeout(timer);
      resolve(row);
    });
  });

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
    /** The panel has lifted the loading cover itself (a failed list is shown with Try again): a page that passes itself over must then SKIP, not ask the cover. */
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
    // A KNOWN list with no covered tool picked has nothing to ask: the page goes on (also after a failed read, when the cover is already up).
    const empty = harnesses !== null && harnesses.length === 0;
    useEffect(() => {
      if (!empty) return;
      if (shown.current) host.current?.skip('not-needed');
      else host.current?.notNeeded();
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
    if (empty) return null;
    return <PermissionsPage step={step} harnesses={harnesses} files={files} />;
  };
}
