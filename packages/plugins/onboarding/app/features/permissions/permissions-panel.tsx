/** The `onboarding.step` panel of the "Permissions" page, made for one machine's client (drawn by the setup flow). */
import { endpointsClient, type PanelProps, type PluginClient } from '@ferretry/kernel/manifest';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { z } from 'zod';
import { OnboardingEndpoints } from '../../../contract/index.ts';
import { defaultPick, type Harness, segmentsOf } from '../agents/agents-model.ts';
import { WaitLine } from '../setup-flow/wait-line.tsx';
import { coveredBy, standingLine, standingOf, UNREAD } from './permissions-model.ts';
import { FileRefused, type PermissionsFiles, PermissionsPage, type ReadFile } from './permissions-page.tsx';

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
const failureOf = (cause: unknown): { readonly status?: number; readonly carrier?: boolean } =>
  typeof cause === 'object' && cause !== null ? (cause as { status?: number; carrier?: boolean }) : {};

/** An answer from the daemon that says no (not the carrier failing, not a file that moved): asking again changes nothing. */
const refusal = (cause: unknown): boolean => {
  const { status, carrier } = failureOf(cause);
  return carrier !== true && typeof status === 'number' && status >= 400 && status < 500 && status !== 409;
};

/** Why the machine said no, in a sentence: a 403 is this device, anything else keeps the machine's own words. */
const refusalWords = (cause: unknown): string =>
  failureOf(cause).status === 403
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
      if (refusal(cause)) throw new FileRefused(refusalWords(cause));
      throw cause;
    }
  },
});

/** The harnesses installed on this machine (`GET /v1/onboarding` `harnesses`), read quietly. */
const readInstalled = async (client: PluginClient): Promise<readonly Harness[]> =>
  (await endpointsClient(OnboardingEndpoints, client).view({ quiet: true })).harnesses ?? [];

/**
 * What the covered tools' files say NOW, in words, for the closing page's row of a step left for later. A list that cannot be read or a
 * file that cannot be read says so: no answer is never shown as an answer.
 */
export async function readStandingNow(client: PluginClient): Promise<string> {
  let installed: readonly Harness[];
  try {
    installed = await readInstalled(client);
  } catch {
    return 'Could not read what applies on this machine.';
  }
  const tools = coveredBy(installed.map(harness => harness.key));
  if (tools.length === 0) return 'Could not read what applies on this machine.';
  const files = filesOf(client);
  const lines = await Promise.all(
    tools.map(async tool => {
      try {
        return standingLine(tool.label, standingOf(await files.read(tool.file)));
      } catch {
        return standingLine(tool.label, UNREAD);
      }
    }),
  );
  return lines.join(' ');
}

type Installed = readonly Harness[] | 'failed' | null;

export function createPermissionsPanel(client: PluginClient) {
  const files = filesOf(client);
  return function PermissionsPanel({ step }: PanelProps): ReactNode {
    const [installed, setInstalled] = useState<Installed>(null);
    const [again, setAgain] = useState(0);
    // biome-ignore lint/correctness/useExhaustiveDependencies: `again` is how Try again asks for the list once more.
    useEffect(() => {
      let current = true;
      readInstalled(client).then(
        list => current && setInstalled(list),
        () => current && setInstalled('failed'),
      );
      return () => {
        current = false;
      };
    }, [again]);
    // The pick of "Which AI" (this run's memory), else the one that page ticks by default.
    const said = step?.segment.agentsOn;
    const harnesses = useMemo(() => {
      if (installed === null || installed === 'failed') return null;
      const on =
        typeof said === 'string'
          ? said.split(',').filter(id => id !== '')
          : segmentsOf(defaultPick(installed), [], installed).on;
      return coveredBy(on);
    }, [installed, said]);
    // The list failed: it is NOT "no tools" (that passes the page over); the page says so and offers Try again, and holds Next.
    useEffect(() => {
      if (installed !== 'failed') return;
      step?.ready();
      step?.act?.({ label: 'Next', disabled: true, onClick: () => undefined });
      return () => step?.act?.(null);
    }, [installed, step]);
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
          </button>
        </p>
      );
    if (harnesses === null)
      return <WaitLine mark="data-permissions-reading">Looking at how your AI tools handle permissions…</WaitLine>;
    return <PermissionsPage step={step} harnesses={harnesses} files={files} />;
  };
}
