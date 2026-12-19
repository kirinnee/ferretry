import type { AgendaId } from '../../../../daemon/lib/inputs/wire.ts';
import type { InputEvent } from '../../../../daemon/lib/inputs/wire.ts';
import type { InputRaise, InputShot, InputTargetFacts } from '../../../../contract/index.ts';
import { EphemeralValues } from '../../../../daemon/lib/inputs/ephemeral-values.ts';
import type { InputAgendaPort, InputJournal, InputLoginPort } from '../../../../daemon/lib/inputs/ports.ts';
import { QuarantineRegistry } from '../../../../daemon/lib/inputs/quarantine.ts';
import { InputRequestService, type InputRequestServiceDependencies } from '../../../../daemon/lib/inputs/service.ts';
import type { ScriptedOriginsView } from '../../../../daemon/lib/inputs/borrowed-grants.ts';
import type { SignInGrantSource } from '../../../../daemon/lib/inputs/borrowed-grants.ts';

export const SESSION = 'mvv6b4qw-49d0158d';

export const FACTS: Extract<InputTargetFacts, { readonly kind: 'terminal' }> = {
  kind: 'terminal',
  paneProof: { paneId: '%3', pid: 4242, sessionCreated: 1_700_000_000 },
  foreground: { pid: 4300, pgid: 4300, comm: 'sudo', argv: 'sudo -v' },
  echo: 'off',
  cursorRow: 1,
  promptLine: '[sudo] password for kirin:',
  promptLineDigest: 'a'.repeat(64),
  program: 'sudo',
  canonical: true,
  recognisedConsumer: true,
};

export const RAISE: InputRaise = {
  target: { kind: 'terminal', key: 'dev' },
  prompt: 'sudo wants your password',
  sensitivity: 'secret',
  submit: 'owner-default',
};

/** The real service over a terminal that always shows `FACTS`, a board that takes every card and an empty journal. */
export function inputRequestService(
  options: {
    readonly crash?: () => boolean;
    /** What the terminal shows; the default is a sudo prompt. A function is asked at every look. */
    readonly facts?: InputTargetFacts | (() => InputTargetFacts);
    /** Whether the daemon proves a code program holds the foreground (`ObserveResult.codeProgram`); asked at every look. */
    readonly codeProgram?: () => boolean;
    /** Every other way the terminal is known besides its key. */
    readonly names?: readonly string[];
    /** The one live session; the default is {@link SESSION}. */
    readonly session?: string;
    /** The picture a page target answers with; none by default. */
    readonly shot?: InputShot;
    /** The dummy probe a page target answers with (lock.ts); absent: the target cannot probe. */
    readonly probe?: (fieldIds: readonly string[]) => Promise<'hidden' | 'shown' | 'aborted'>;
    /** Saved logins, for the facts the lock may read; none by default. */
    readonly logins?: InputLoginPort;
    /** Whether the ferret steered a page (the login observer); absent: no observer, so every page counts as steered. */
    readonly steered?: (since: number) => boolean;
    /** A whole login observer (the real one, say), in place of `steered`. */
    readonly observer?: InputRequestServiceDependencies['observer'];
    /** Where page scripts ran across the machine, as the standing rules keep it; with no grant that ever fills. */
    readonly scriptedOrigins?: () => ScriptedOriginsView;
    /** Where page scripts ran as Browsers told the Vault (`MachineScripts`, `VaultApi.scriptedOn`). */
    readonly scripts?: { scriptedOrigins(): ScriptedOriginsView };
    /** The agenda the cards are raised on; absent: a board that takes every card and says nothing. */
    readonly agenda?: InputAgendaPort;
    /** Whether the page target arms a pagehide clear it is asked to try (`armClear: 'try'`); absent: it never can. */
    readonly arms?: boolean;
    /** Who is told how a request ended; absent: nobody. */
    readonly notifier?: InputRequestServiceDependencies['notifier'];
    /** Called each time the journal is written (a request or a hold), before it answers. */
    readonly journalled?: (event: unknown) => unknown;
    /** Called with the arguments of every audit record the service writes (record, saved, stored). */
    readonly audited?: (entry: unknown) => void;
    /** The journal itself, in place of the fake one: lets a test put the real state-journal adapter behind the service. */
    readonly journal?: InputJournal;
    /** The target port itself, in place of the fake terminal: lets a test put the real adapter in front of it. */
    readonly target?: InputRequestServiceDependencies['target'];
  } = {},
) {
  const live = options.session ?? SESSION;
  const writes: string[] = [];
  const events: InputEvent[] = [];
  let card = 1;
  let id = 1;
  const clock = { now: () => Date.parse('2026-10-30T12:00:00.000Z') };
  const quarantine = new QuarantineRegistry(clock);
  const values = new EphemeralValues(clock);
  const service = new InputRequestService({
    target: options.target ?? {
      observe: async () => {
        if (options.crash?.() === true) throw new Error('the terminal subsystem fell over');
        return {
          ok: true,
          facts: typeof options.facts === 'function' ? options.facts() : (options.facts ?? FACTS),
          ...(options.codeProgram?.() === true ? { codeProgram: true as const } : {}),
          ...(options.names === undefined ? {} : { names: options.names }),
        };
      },
      ...(options.shot === undefined ? {} : { shoot: async () => options.shot }),
      ...(options.probe === undefined
        ? {}
        : {
            probe: async (_session, _target, _facts, fieldIds) =>
              await (options.probe as NonNullable<typeof options.probe>)(fieldIds),
          }),
      type: async (_session, _target, values, _submit, _expected, typeOptions) => {
        if (typeOptions?.armClear === 'try') typeOptions.armed?.(options.arms === true);
        writes.push(...values.map(value => value.text));
        return 'typed';
      },
    },
    agenda: options.agenda ?? {
      raise: async () => ({ ok: true, id: `A${card++}` as AgendaId }),
      close: async () => undefined,
      promptOf: async () => 'sudo wants your password',
    },
    notifier: options.notifier ?? { tell: async () => undefined },
    journal: options.journal ?? {
      publish: async (_session, event) => {
        events.push(event);
        await options.journalled?.(event);
      },
      history: async () => [],
      quarantine: async (_session, event) => void options.journalled?.(event),
      quarantines: async () => [],
    },
    audit: {
      record: async (...entry) => void options.audited?.(entry),
      saved: async (...entry) => void options.audited?.(entry),
      stored: async (...entry) => void options.audited?.(entry),
    },
    clock,
    ids: { requestId: () => (id++).toString(16).padStart(32, '0') },
    timers: { after: async () => await new Promise<void>(() => undefined) },
    sessions: { ended: async candidate => candidate !== live, all: async () => [live] },
    values,
    quarantine,
    redact: async text => values.scrubAll(text),
    ...(options.logins === undefined ? {} : { logins: options.logins }),
    ...(options.scripts === undefined ? {} : { scripts: options.scripts }),
    ...(options.scriptedOrigins === undefined
      ? {}
      : {
          grants: {
            enabled: () => false,
            of: () => [],
            scriptedOrigins: options.scriptedOrigins,
          } as unknown as SignInGrantSource,
        }),
    ...(options.observer !== undefined
      ? { observer: options.observer }
      : options.steered === undefined
        ? {}
        : {
            observer: {
              delivered: async () => undefined,
              shown: async () => undefined,
              tainted: (_session: string, _kind: string, since: number) =>
                (options.steered as NonNullable<typeof options.steered>)(since),
            },
          }),
  });
  return { service, writes, events, quarantine, values };
}
