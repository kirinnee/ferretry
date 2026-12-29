/**
 * The Agents tab (today's v4 Agents tab): how agents behave on this machine, in the order a person reaches for it —
 * what they may do (permissions, what they may control), then how they come back (auto-resume, agenda mode,
 * conversations). The Warden, learning and pack settings are their own plugins' tabs here.
 *
 * Auto-resume is one `machine.settings` change (`machine-settings.ts`: the wire carries them all
 * together, so a section that edits one never clobbers the rest), applied through the same preview-and-apply panel as
 * every Machines change. Whether a caller may save, and whether a loosening waits for the owner, is the daemon's answer
 * (`machine.authority`, `changes.authority`): this screen asks, it does not decide. A setting Runtimes holds no file
 * for is written to the file that owns it, through the kernel's config file routes: "Keep in sync" is
 * `conversation.yaml`, "What agents may control" is `limits.yaml` and "Agenda mode" is `agenda.yaml`.
 */

import { Loading, WaitsForYourOk } from '@ferretry/app/ui';
import {
  FILE_PROBLEM_WORDS,
  replacedWaitingWords,
  savedBesideWaitingWords,
  waitingChangeWords,
  waitingValueWords,
} from '@ferretry/kernel/contract';
import { ChoiceCards, daemonOfClient, SettingRow, SettingSwitch, UnsavedHint } from '@ferretry/app';
import { displayCallsign } from '@ferretry/core-ferrets/contract';
import { ShieldCheck, ShieldOff } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import {
  AGENDA_FILE,
  AGENDA_PLUGIN,
  type AgentControl,
  LIMITS_FILE,
  LIMITS_PLUGIN,
  type MachineView,
  sameAgentControl,
} from '../../../../contract/index.ts';
import { useConfigFileChanges } from '../../../hooks/use-config-file-changes.ts';
import type { LiveRuntimesClient } from '../../../lib/client.ts';
import { readAgendaMode, saveAgendaMode } from '../../../lib/agenda-mode-file.ts';
import { readAgentControl, saveAgentControl } from '../../../lib/agent-control-file.ts';
import { CONVERSATION_FILE, readKeepInSyncDocument, saveKeepInSync } from '../../../lib/conversation-file.ts';
import { reasonOf } from '../../../lib/config-files.ts';
import { PERMISSION_FILES, readPermissionMode, savePermissionMode } from '../../../lib/harness-permission-files.ts';
import { Button, cn } from '../../../ui.ts';
import { type AccountChanges, ChangeApplyPanel, useAccountChanges } from '../shell/apply-change-panel.tsx';
import { Block, FleetGroup } from '../shell/fleet-group.tsx';
import type { MachineTabProps } from '../shell/machine-tab.ts';
import {
  AGENDA_MODE_WORDS,
  AGENT_CONTROL_KINDS,
  AGENT_CONTROL_WORDS,
  AGENT_PERMISSION_LINES,
  AGENT_PERMISSION_SEGMENTS,
  type AgentPermissions,
  agentPermissionDetail,
  AUTO_RESUME_WORDS,
  autoResumeSentence,
  KEEP_IN_SYNC_EXPLANATION,
  runningSessionsSentence,
} from './agents-words.ts';
import { FerretryAskSection } from './ferretry-ask-section.tsx';
import { machineSettings } from './machine-settings.ts';

/** Only who a ferret is, from Ferrets' own list: the rest of a row is not read here. */
const FerretNamesSchema = z.array(z.looseObject({ id: z.string(), name: z.string() }));

interface SectionProps {
  readonly machine: MachineView;
  readonly machineName: string;
  readonly changes: AccountChanges;
  readonly onSaved: () => void;
}

/** One on/off row in the compact kit: the title and a switch on one line, the long explanation behind the (i). */
function SwitchRow({
  checked,
  onChange,
  label,
  hint,
  explanation,
  disabled = false,
  children,
}: {
  readonly checked: boolean;
  readonly onChange: (next: boolean) => void;
  readonly label: string;
  readonly hint?: React.ReactNode;
  readonly explanation: string;
  readonly disabled?: boolean;
  /** Under the row, always shown. */
  readonly children?: React.ReactNode;
}) {
  return (
    <SettingRow
      name={label}
      {...(hint === undefined ? {} : { hint })}
      explanation={explanation}
      control={labelId => (
        <SettingSwitch checked={checked} onChange={onChange} labelledBy={labelId} disabled={disabled} />
      )}
    >
      {children}
    </SettingRow>
  );
}

const PERMISSION_ICONS: Readonly<Record<AgentPermissions, React.ReactNode>> = {
  auto: <ShieldCheck size={18} aria-hidden="true" />,
  skip: <ShieldOff size={18} aria-hidden="true" />,
};

/**
 * Settings › Agents › Agent permissions. The choice is `permissionMode` in the two harness files, because that is all a
 * launch reads (`harness-permission-files.ts`); it saves as soon as it is picked, like Keep in sync.
 */
function AgentPermissionsSection({
  client,
  machine,
  machineName,
}: {
  readonly client: LiveRuntimesClient;
  readonly machine: MachineView;
  readonly machineName: string;
}) {
  const [mode, setMode] = useState<AgentPermissions | null>(null);
  const [changedFrom, setChangedFrom] = useState<AgentPermissions | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ readonly tone: 'warn' | 'err'; readonly text: string } | null>(null);

  const read = useCallback((): (() => void) => {
    let live = true;
    readPermissionMode(client).then(
      saved => {
        if (live && saved !== null) setMode(saved);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [client]);
  useEffect(read, [read]);
  useConfigFileChanges(client, PERMISSION_FILES[0].file, () => void read(), PERMISSION_FILES[0].plugin);
  useConfigFileChanges(client, PERMISSION_FILES[1].file, () => void read(), PERMISSION_FILES[1].plugin);

  const pick = (next: AgentPermissions): void => {
    if (next === mode) return;
    const before = mode;
    setBusy(true);
    setNote(null);
    savePermissionMode(client, next).then(
      result => {
        setBusy(false);
        if (result === 'broken')
          return setNote({ tone: 'err', text: 'A harness file has a problem; fix it in the Files panel first.' });
        setMode(next);
        setChangedFrom(before);
      },
      (failure: unknown) => {
        setBusy(false);
        setNote({ tone: 'err', text: reasonOf(failure) });
      },
    );
  };
  const shown = mode ?? 'skip';
  return (
    <FleetGroup label="Agent permissions" name="agent-permissions">
      <Block>
        {/* Two cards side by side; only the chosen one's sentence is shown, under them. */}
        <ChoiceCards
          label="Agent permissions"
          value={mode}
          disabled={busy || mode === null}
          onChange={value => pick(value as AgentPermissions)}
          options={(['auto', 'skip'] as const).map(id => ({
            id,
            title: AGENT_PERMISSION_SEGMENTS[id],
            line: AGENT_PERMISSION_LINES[id],
            icon: PERMISSION_ICONS[id],
          }))}
        />
        <p className="m-0 text-cell leading-base text-muted" data-agent-permissions-detail="">
          {agentPermissionDetail(shown, machineName)}
        </p>
        {changedFrom !== null && changedFrom !== mode && machine.runningSessions > 0 ? (
          <p className="m-0 text-cell leading-base text-warn" data-agent-permissions-running="">
            Applies to new sessions. {runningSessionsSentence(machine.runningSessions, changedFrom)}
          </p>
        ) : (
          <p className="m-0 text-meta leading-base text-muted" data-agent-permissions-hint="">
            Claude Code and Codex. Applies to new sessions.
          </p>
        )}
        {note === null ? null : (
          <p
            role="status"
            className={cn('m-0 text-meta leading-base', note.tone === 'err' ? 'text-err' : 'text-warn')}
            data-agent-permissions-note=""
          >
            {note.text}
          </p>
        )}
        {PERMISSION_FILES.map(each => (
          <WaitsForYourOk
            key={each.file}
            daemon={daemonOfClient(client)}
            file={each.file}
            onAnswered={() => void read()}
          />
        ))}
      </Block>
    </FleetGroup>
  );
}

/**
 * Settings › Agents › What agents may control. The page starts from the switches IN EFFECT (the machine's own answer), shows
 * a change that WAITS beside them, and Save sends only the switches the person changed (`saveAgentControl`): what waits in
 * `limits.yaml` is neither put into effect nor discarded by it. A switch turned ON is a loosening the daemon holds for the
 * owner, and the page says so.
 */
function AgentControlSection({
  client,
  machine,
  machineName,
  authority,
  onRefresh,
}: {
  readonly client: LiveRuntimesClient;
  readonly machine: MachineView;
  readonly machineName: string;
  readonly authority: AccountChanges['authority'];
  /** Re-read the machine's own view (what is IN EFFECT): `limits.yaml` moved elsewhere. */
  readonly onRefresh: () => void;
}) {
  /** What is IN EFFECT: the machine's answer, which a save refreshes from the daemon's own answer. */
  const [saved, setSaved] = useState<AgentControl>(machine.agentControl);
  const [draft, setDraft] = useState<AgentControl>(machine.agentControl);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  /** What the last save left: HELD (the person's own widening waits) or in effect with another change still waiting. */
  const [left, setLeft] = useState<{ readonly held: boolean; readonly sentences: readonly string[] } | null>(null);
  const [replaced, setReplaced] = useState<readonly string[]>([]);
  const [problem, setProblem] = useState(false);
  /** Why a switch was not saved (a call that failed after earlier ones were already in effect). */
  const [notSaved, setNotSaved] = useState<{
    readonly kinds: readonly (keyof AgentControl)[];
    readonly text: string;
    /** It came from "Keep it off": the switch is already off in the draft AND in effect, so nothing it names differs; it must still be seen. */
    readonly keptOff?: true;
  } | null>(null);
  /** What the file on disk says and how it stands: its text is the WAITING one only when its state is `pending`. */
  const [file, setFile] = useState<{
    readonly onDisk: AgentControl | null;
    readonly waiting: boolean;
    readonly invalid: boolean;
    readonly etag: string;
  }>({ onDisk: null, waiting: false, invalid: false, etag: '' });
  /** What the file looked like when the notes under the switches were written: they stay while it still reads that way. */
  const notesAt = useRef<{ readonly etag: string; readonly waiting: boolean; readonly invalid: boolean } | null>(null);
  /** Stops the read that is still running: only the newest read counts. */
  const stopRead = useRef<() => void>(() => undefined);
  const savedRef = useRef<AgentControl>(machine.agentControl);
  /** The switches whose waiting value differs from the one in effect: only a file that really WAITS has any. */
  const waitingKinds =
    file.onDisk === null || !file.waiting
      ? []
      : AGENT_CONTROL_KINDS.filter(kind => file.onDisk?.[kind] !== saved[kind]);

  const read = useCallback((): (() => void) => {
    stopRead.current();
    let live = true;
    readAgentControl(client).then(
      next => {
        if (live) setFile(next);
      },
      () => undefined,
    );
    const stop = (): void => {
      live = false;
    };
    stopRead.current = stop;
    return stop;
  }, [client]);
  useEffect(read, [read]);
  // The file moved (a confirm elsewhere, fy, a ferret, this page's own save): re-read the file AND what is in effect. An
  // edit in progress stays the person's (the draft is not touched). What an earlier save said stays only while the file
  // read now still agrees with it (same etag, same state): its own frame changes nothing, a change made elsewhere does.
  useEffect(() => {
    const at = notesAt.current;
    if (at === null) return;
    if (at.etag === file.etag && at.waiting === file.waiting && at.invalid === file.invalid) return;
    notesAt.current = null;
    setLeft(null);
    setReplaced([]);
    setProblem(false);
    // "X was not saved: reason" is NOT dropped here: it is about a save that did not happen, not about what the file says now.
    // It goes when a save starts or when one of ITS switches is flipped.
  }, [file]);
  const moved = (): void => {
    void read();
    onRefresh();
  };
  useConfigFileChanges(client, LIMITS_FILE, moved, LIMITS_PLUGIN);
  // The machine's answer moved (a refresh): an edit in progress is the person's, an untouched switch follows it.
  useEffect(() => {
    const before = savedRef.current;
    savedRef.current = machine.agentControl;
    setSaved(machine.agentControl);
    // Each switch the person has not touched follows what is in effect; one they flipped stays theirs.
    setDraft(now =>
      AGENT_CONTROL_KINDS.reduce<AgentControl>(
        (next, kind) => ({ ...next, [kind]: now[kind] === before[kind] ? machine.agentControl[kind] : now[kind] }),
        now,
      ),
    );
  }, [machine.agentControl]);

  const pending = !sameAgentControl(draft, saved);
  // "X was not saved" goes once nothing of it is left to save: Undo, or every switch it names flipped back to what is in effect.
  // A failed "Keep it off" is the exception: its switch is off in the draft and in effect from the start, so only a new save or a flip of that switch clears it.
  useEffect(() => {
    if (notSaved !== null && notSaved.keptOff !== true && !notSaved.kinds.some(kind => draft[kind] !== saved[kind]))
      setNotSaved(null);
  }, [notSaved, draft, saved]);
  /** What a save came to: what is IN EFFECT now (from the daemon's answers), what waits, and which switch was not saved. */
  const settle = (
    result: Awaited<ReturnType<typeof saveAgentControl>>,
    wanted: AgentControl,
    keptOff = false,
  ): void => {
    setBusy(false);
    savedRef.current = result.agentControl;
    setSaved(result.agentControl);
    // Each switch goes back to what is IN EFFECT (a held one waits, it is not on); only a switch that was NOT saved keeps
    // the person's word, so it can be saved again.
    setDraft(
      result.notSaved.reduce<AgentControl>((next, kind) => ({ ...next, [kind]: wanted[kind] }), result.agentControl),
    );
    setReplaced(result.replaced);
    setProblem(result.problem);
    notesAt.current = {
      etag: result.etag ?? file.etag,
      waiting: result.etag === null ? file.waiting : result.held || result.waiting.length > 0,
      invalid: result.etag === null ? file.invalid : result.problem,
    };
    setNotSaved(
      result.failure === null
        ? null
        : {
            kinds: result.notSaved,
            text: `${result.notSaved.map(kind => AGENT_CONTROL_WORDS[kind].title).join(', ')} ${result.notSaved.length === 1 ? 'was' : 'were'} not saved: ${result.failure.reason}`,
            ...(keptOff ? { keptOff: true as const } : {}),
          },
    );
    if (result.held || result.waiting.length > 0) setLeft({ held: result.held, sentences: result.waiting });
    read();
  };
  const start = (): void => {
    setBusy(true);
    setRefusal(null);
    setLeft(null);
    setReplaced([]);
    setNotSaved(null);
  };
  const save = (): void => {
    start();
    saveAgentControl(client, saved, draft).then(
      result => settle(result, draft),
      (failure: unknown) => {
        setBusy(false);
        setRefusal(reasonOf(failure));
      },
    );
  };
  /** "Keep it off": a waiting ON of a switch that is off in effect is dropped by saying OFF again, as `fy` does. */
  const keepOff = (kind: keyof AgentControl): void => {
    start();
    // The other switches the person has flipped but not saved stay as they are.
    const others = AGENT_CONTROL_KINDS.filter(other => other !== kind && draft[other] !== saved[other]);
    saveAgentControl(client, saved, { ...saved, [kind]: false }, [kind]).then(
      result => {
        settle(result, { ...saved, [kind]: false }, true);
        setDraft(now => others.reduce<AgentControl>((next, other) => ({ ...next, [other]: draft[other] }), now));
      },
      (failure: unknown) => {
        setBusy(false);
        setRefusal(reasonOf(failure));
      },
    );
  };
  return (
    <FleetGroup label="What agents may control" name="agent-control">
      {AGENT_CONTROL_KINDS.map(kind => (
        <SwitchRow
          key={kind}
          checked={draft[kind]}
          disabled={busy}
          label={AGENT_CONTROL_WORDS[kind].title}
          {...(waitingKinds.includes(kind)
            ? {
                // Both: the row's own hint may be a safety sentence, and it must not vanish just when something waits.
                hint: (
                  <>
                    {AGENT_CONTROL_WORDS[kind].hint}
                    <span className="block text-warn" data-agent-control-waiting-value="">
                      {waitingValueWords(!saved[kind])}
                    </span>
                  </>
                ),
              }
            : AGENT_CONTROL_WORDS[kind].hint === undefined
              ? {}
              : { hint: AGENT_CONTROL_WORDS[kind].hint })}
          explanation={AGENT_CONTROL_WORDS[kind].detail}
          onChange={on => {
            setDraft({ ...draft, [kind]: on });
            setRefusal(null);
            setLeft(null);
            setNotSaved(now => (now?.kinds.includes(kind) === true ? null : now));
          }}
        >
          {waitingKinds.includes(kind) && !saved[kind] ? (
            <div className="px-panel pb-3">
              <Button type="button" data-agent-control-keep-off={kind} disabled={busy} onClick={() => keepOff(kind)}>
                Keep it off
              </Button>
            </div>
          ) : null}
        </SwitchRow>
      ))}
      <Block>
        <p className="m-0 text-meta leading-base text-muted" data-agent-control-hint="">
          Applies to an agent’s next action on {machineName}; nothing already running is interrupted.
        </p>
        {notSaved === null ? null : (
          <p role="alert" className="m-0 text-cell leading-base text-err" data-agent-control-not-saved="">
            {notSaved.text}
          </p>
        )}
        {problem || file.invalid ? (
          <p role="status" className="m-0 text-meta leading-base text-warn" data-agent-control-problem="">
            {FILE_PROBLEM_WORDS}
          </p>
        ) : null}
        {replaced.length > 0 ? (
          <p role="status" className="m-0 text-meta leading-base text-muted" data-agent-control-replaced="">
            {replacedWaitingWords(replaced)}
          </p>
        ) : null}
        {left !== null && left.sentences.length > 0 ? (
          <p role="status" className="m-0 text-meta leading-base text-warn" data-agent-control-note="">
            {left.held ? waitingChangeWords(left.sentences) : savedBesideWaitingWords(left.sentences)}
          </p>
        ) : null}
        <WaitsForYourOk daemon={daemonOfClient(client)} file={LIMITS_FILE} onAnswered={moved} />
        {pending ? (
          <ChangeApplyPanel
            machineName={machineName}
            authority={authority}
            busy={busy}
            refusal={refusal}
            submitLabel="Save what agents may control"
            onSubmit={save}
          >
            <UnsavedHint dirty />
            <Button type="button" data-agent-control-undo="" onClick={() => setDraft(saved)}>
              Undo
            </Button>
          </ChangeApplyPanel>
        ) : refusal === null ? null : (
          <p role="alert" className="m-0 text-cell leading-base text-err" data-change-refusal="">
            {refusal}
          </p>
        )}
      </Block>
    </FleetGroup>
  );
}

/** A ferret the last auto-resume pass skipped, as a person knows it: its callsign when the machine still lists it, else the first part of its id. */
const shortId = (sessionId: string): string => sessionId.slice(0, 8);

function AutoResumeSection({
  machine,
  machineName,
  changes,
  onSaved,
  client,
}: SectionProps & { readonly client: LiveRuntimesClient }) {
  const current = machine.autoResume ? 'on' : 'off';
  const [draft, setDraft] = useState<'on' | 'off'>(current);
  const pending = draft !== current;
  const last = machine.lastAutoResume;
  const [callsigns, setCallsigns] = useState<ReadonlyMap<string, string>>(new Map());
  const skipped = last?.skipped.length ?? 0;
  useEffect(() => {
    if (skipped === 0) return;
    let live = true;
    client.call('GET /v1/ferrets').then(
      answer => {
        const rows = FerretNamesSchema.safeParse(answer);
        if (live && rows.success) setCallsigns(new Map(rows.data.map(row => [row.id, displayCallsign(row.name)])));
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [client, skipped]);
  const save = (): void => {
    void changes.apply(machineSettings(machine, { autoResume: draft === 'on' })).then(result => {
      if (result.kind !== 'applied') return;
      onSaved();
    });
  };
  return (
    <FleetGroup label="Auto-resume after restart" name="auto-resume">
      <SwitchRow
        checked={draft === 'on'}
        label="Resume ferrets after a restart"
        explanation={AUTO_RESUME_WORDS[draft].detail}
        onChange={on => {
          setDraft(on ? 'on' : 'off');
          changes.clear();
        }}
      />
      {last === null && !pending ? null : (
        <Block>
          {last === null ? null : (
            <div className="flex min-w-0 flex-col gap-1" data-auto-resume-summary="">
              <p className="m-0 text-ui font-semibold text-fg">{autoResumeSentence(last.resumed)}</p>
              {last.skipped.map(item => (
                <p key={item.sessionId} className="m-0 text-meta leading-base text-warn" data-auto-resume-skipped="">
                  Couldn’t auto-resume {callsigns.get(item.sessionId) || shortId(item.sessionId)}: {item.reason}
                </p>
              ))}
            </div>
          )}
          {pending ? (
            <ChangeApplyPanel
              machineName={machineName}
              authority={changes.authority}
              busy={changes.busy}
              refusal={changes.refusal}
              submitLabel="Save auto-resume"
              onSubmit={save}
            >
              <UnsavedHint dirty />
              <Button type="button" data-auto-resume-undo="" onClick={() => setDraft(current)}>
                Keep {AUTO_RESUME_WORDS[current].title}
              </Button>
            </ChangeApplyPanel>
          ) : null}
        </Block>
      )}
    </FleetGroup>
  );
}

/**
 * Settings › Agents › Agenda mode. The switch is `agendaMode` in `agenda.yaml` — the file the Agenda plugin reads at every
 * ferret start (`agenda-mode-file.ts`) — so the page reads it from there and Save writes it there. It is never a
 * loosening, so a save applies at once.
 */
function AgendaModeSection({
  client,
  machineName,
  authority,
}: {
  readonly client: LiveRuntimesClient;
  readonly machineName: string;
  readonly authority: AccountChanges['authority'];
}) {
  const [saved, setSaved] = useState<'on' | 'off' | null>(null);
  const [draft, setDraft] = useState<'on' | 'off' | null>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const savedRef = useRef<'on' | 'off' | null>(null);

  const read = useCallback((): (() => void) => {
    let live = true;
    readAgendaMode(client).then(
      on => {
        if (!live || on === null) return;
        const next = on ? 'on' : 'off';
        const before = savedRef.current;
        savedRef.current = next;
        setSaved(next);
        // An edit in progress is the person's: only a draft that was not edited follows the file.
        setDraft(now => (now === null || now === before ? next : now));
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [client]);
  useEffect(read, [read]);
  useConfigFileChanges(client, AGENDA_FILE, () => void read(), AGENDA_PLUGIN);

  const pending = saved !== null && draft !== null && draft !== saved;
  const save = (): void => {
    if (draft === null) return;
    setBusy(true);
    setRefusal(null);
    saveAgendaMode(client, draft === 'on').then(
      result => {
        setBusy(false);
        if (result === 'broken') return setRefusal('agenda.yaml has a problem; fix it in the Files panel first.');
        savedRef.current = draft;
        setSaved(draft);
      },
      (failure: unknown) => {
        setBusy(false);
        setRefusal(reasonOf(failure));
      },
    );
  };
  return (
    <FleetGroup label="Agenda mode" name="agenda-mode">
      <SwitchRow
        checked={draft === 'on'}
        disabled={draft === null}
        label="Agenda mode for new ferrets"
        explanation={AGENDA_MODE_WORDS[draft ?? 'on'].detail}
        onChange={on => {
          setDraft(on ? 'on' : 'off');
          setRefusal(null);
        }}
      />
      {pending && saved !== null ? (
        <Block>
          <ChangeApplyPanel
            machineName={machineName}
            authority={authority}
            busy={busy}
            refusal={refusal}
            submitLabel="Save agenda mode"
            onSubmit={save}
          >
            <UnsavedHint dirty />
            <Button type="button" data-agenda-mode-undo="" onClick={() => setDraft(saved)}>
              Keep {AGENDA_MODE_WORDS[saved].title}
            </Button>
          </ChangeApplyPanel>
        </Block>
      ) : refusal === null ? null : (
        <Block>
          <p role="alert" className="m-0 text-cell leading-base text-err" data-change-refusal="">
            {refusal}
          </p>
        </Block>
      )}
      <li className="px-panel py-3 empty:hidden">
        <WaitsForYourOk daemon={daemonOfClient(client)} file={AGENDA_FILE} onAnswered={() => void read()} />
      </li>
    </FleetGroup>
  );
}

/** Settings › Agents › Conversations: whether Continue lists this computer's own CLI conversations. */
function ConversationsSection({ client }: { readonly client: LiveRuntimesClient }) {
  const [on, setOn] = useState(true);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ readonly tone: 'warn' | 'err'; readonly text: string } | null>(null);

  const read = useCallback((): (() => void) => {
    let live = true;
    readKeepInSyncDocument(client).then(
      document => {
        if (live && document !== null) setOn(document.on);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [client]);
  useEffect(read, [read]);
  useConfigFileChanges(client, CONVERSATION_FILE, () => void read(), 'conversation');

  const toggle = (): void => {
    const next = !on;
    setBusy(true);
    setNote(null);
    saveKeepInSync(client, next).then(
      result => {
        setBusy(false);
        if (result === 'broken')
          return setNote({ tone: 'err', text: 'conversation.yaml has a problem; fix it in the Files panel first.' });
        setOn(next);
      },
      (failure: unknown) => {
        setBusy(false);
        setNote({ tone: 'err', text: reasonOf(failure) });
      },
    );
  };

  return (
    <FleetGroup label="Conversations" name="conversations">
      <SwitchRow
        checked={on}
        label="Keep in sync"
        explanation={KEEP_IN_SYNC_EXPLANATION}
        disabled={busy}
        onChange={toggle}
      />
      {note === null ? null : (
        <Block>
          <p
            role="status"
            className={cn('m-0 text-meta leading-base', note.tone === 'err' ? 'text-err' : 'text-warn')}
            data-keep-in-sync-note=""
          >
            {note.text}
          </p>
        </Block>
      )}
      <li className="px-panel py-3 empty:hidden">
        <WaitsForYourOk daemon={daemonOfClient(client)} file={CONVERSATION_FILE} onAnswered={() => void read()} />
      </li>
    </FleetGroup>
  );
}

export function AgentsTab({ client, machine, machineName, checking, onRetry, onRefresh }: MachineTabProps) {
  const changes = useAccountChanges({ client });
  const onSaved = onRefresh ?? onRetry;

  if (machine === null)
    return checking ? (
      <Loading kind="page" label={`Checking ${machineName}…`} />
    ) : (
      <div className="flex min-w-0 flex-col gap-5">
        <p role="status" className="m-0 text-cell text-muted" data-agents-waiting="">
          {machineName}’s agent settings show once it answers.
        </p>
      </div>
    );

  const props = { machine, machineName, changes, onSaved };
  return (
    <div className="flex min-w-0 flex-col" data-agents-tab="">
      <div className="mb-6 flex min-w-0 flex-col gap-1" data-agents-heading="">
        <p className="m-0 text-cell leading-base text-muted">
          How agents behave on {machineName}: what they may do and control, and whether they come back after a restart.
        </p>
      </div>
      <AgentPermissionsSection client={client} machine={machine} machineName={machineName} />
      <FerretryAskSection client={client} />
      <AgentControlSection
        client={client}
        machine={machine}
        machineName={machineName}
        authority={changes.authority}
        onRefresh={onSaved}
      />
      <AutoResumeSection key={`resume-${String(machine.autoResume)}`} {...props} client={client} />
      <AgendaModeSection client={client} machineName={machineName} authority={changes.authority} />
      <ConversationsSection client={client} />
    </div>
  );
}
