/**
 * "PERMISSIONS": ONE page, ONE question for every harness the person picked, asked once in plain words with two choices:
 * "Let ferrets act without asking (recommended for your own machine)" (Skip: the harness's never-ask flag) or "Ask me before
 * risky actions" (Auto). The default, with no answer in a file, is Skip. A pick is NOT a write: only the footer's Next writes
 * (`step.commit`, contract rule 8), once per file that changed, against the etag it read; `Later` and Back never write. A file
 * the page cannot read safely (its text is withheld, it does not parse, or a change to it waits for the owner) shows its harness
 * as unknown, writes nothing and says where to change it. The dangerous-rm waiver is a separate Settings switch and is NOT
 * offered here.
 */
import { ChoiceList, type ChoiceListOption, StepDemo } from '@ferretry/app';
import type { StepHost } from '@ferretry/kernel/contract';
import { PermissionDemo } from '@ferretry/plugin-runtimes/import-kit';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { WaitLine } from '../setup-flow/wait-line.tsx';
import { type Mode, type PermissionHarness, allSetTo, isAutonomous, modeOf, withMode } from './permissions-model.ts';

/** The route pair that reads and writes a config file (the kernel's: no plugin owns it). */
export interface PermissionsFiles {
  readonly read: (file: string) => Promise<ReadFile>;
  /** Writes the whole text against the etag it was read at; `held` when the owner has to confirm it before it takes effect. */
  readonly write: (file: string, text: string, etag: string) => Promise<'applied' | 'held'>;
}

export interface ReadFile {
  readonly text: string;
  readonly etag: string;
  /** Where the file is on the machine, for "Change this at the machine: <file>". */
  readonly where: string;
  /** The daemon did not show the text (it looks like a credential, or does not parse): it must not be written. */
  readonly withheld: boolean;
  /** An earlier change to the file waits for the owner: a write from here would overwrite it. */
  readonly pending: boolean;
}

const OPTIONS: readonly ChoiceListOption[] = [
  {
    id: 'skip',
    title: 'Let ferrets act without asking (recommended for your own machine)',
    value: 'They run commands and change files with no prompt.',
  },
  { id: 'auto', title: 'Ask me before risky actions', value: 'They stop and ask first.' },
];

const HELD = 'Saved, but the owner has to confirm it before it takes effect. Press Next to go on.';
const WAITING = 'A change to this file is waiting for your OK. Confirm or discard it in Settings › Files first.';

/** What a harness's file said when the page read it: its mode, or why none can be told. */
type Saved =
  | { readonly kind: 'mode'; readonly mode: Mode; readonly file: ReadFile }
  | { readonly kind: 'unknown'; readonly where: string }
  | { readonly kind: 'failed'; readonly words: string };

const sentenceOf = (cause: unknown): string => {
  const said = cause instanceof Error ? cause.message.trim() : '';
  return said === '' ? 'This machine did not answer.' : said;
};

const savedOf = (file: ReadFile): Saved => {
  const mode = file.withheld || file.pending ? null : modeOf(file.text);
  return mode === null ? { kind: 'unknown', where: file.where } : { kind: 'mode', mode, file };
};

export function PermissionsPage({
  step,
  harnesses,
  files,
}: {
  readonly step: StepHost | undefined;
  /** The harnesses the person picked that have a permission mode (`coveredBy`). */
  readonly harnesses: readonly PermissionHarness[];
  readonly files: PermissionsFiles;
}): ReactNode {
  const [saved, setSaved] = useState<Readonly<Record<string, Saved>> | null>(null);
  const [picked, setPicked] = useState<Readonly<Record<string, Mode>>>({});
  /** Counts the presses of "Try again": each reads the files once more. */
  const [attempt, setAttempt] = useState(0);
  const host = useRef(step);
  host.current = step;

  const load = useCallback(async (): Promise<Readonly<Record<string, Saved>>> => {
    const entries = await Promise.all(
      harnesses.map(async harness => {
        try {
          return [harness.key, savedOf(await files.read(harness.file))] as const;
        } catch (cause) {
          return [harness.key, { kind: 'failed', words: sentenceOf(cause) } as Saved] as const;
        }
      }),
    );
    return Object.fromEntries(entries);
  }, [harnesses, files]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is how Try again asks for the read once more.
  useEffect(() => {
    let current = true;
    void load().then(read => {
      if (!current) return;
      setSaved(read);
      host.current?.ready();
    });
    return () => {
      current = false;
    };
  }, [load, attempt]);

  const modeOfHarness = (key: string): Mode | null => {
    const entry = saved?.[key];
    return entry?.kind === 'mode' ? (picked[key] ?? entry.mode) : null;
  };
  const shown: Record<string, Mode> = {};
  for (const harness of harnesses) {
    const mode = modeOfHarness(harness.key);
    if (mode !== null) shown[harness.key] = mode;
  }
  const writable = Object.keys(shown);
  const autonomous = isAutonomous(shown);

  const pick = (mode: Mode): void => {
    setPicked(allSetTo(writable, mode));
  };

  // What Next saves follows the pick: nothing when every file already says what is shown.
  useEffect(() => {
    if (saved === null || host.current === undefined) return;
    const changed = harnesses.filter(harness => {
      const entry = saved[harness.key];
      return entry?.kind === 'mode' && picked[harness.key] !== undefined && picked[harness.key] !== entry.mode;
    });
    if (changed.length === 0) {
      host.current.commit(null);
      return;
    }
    host.current.commit(async () => {
      let held = false;
      for (const harness of changed) {
        const fresh = savedOf(
          await files.read(harness.file).catch((cause: unknown) => {
            throw new Error(sentenceOf(cause));
          }),
        );
        if (fresh.kind !== 'mode') throw new Error(fresh.kind === 'unknown' ? WAITING : fresh.words);
        const mode = picked[harness.key] as Mode;
        const outcome = await files
          .write(harness.file, withMode(fresh.file.text, mode), fresh.file.etag)
          .catch((cause: unknown) => {
            throw new Error(sentenceOf(cause));
          });
        held ||= outcome === 'held';
      }
      setSaved(await load());
      setPicked({});
      if (held) throw new Error(HELD);
    });
  }, [harnesses, picked, saved, files, load]);

  if (saved === null)
    return <WaitLine mark="data-permissions-reading">Looking at how your AI tools handle permissions…</WaitLine>;
  const first = harnesses.find(harness => shown[harness.key] !== undefined);
  const skipping = harnesses.filter(harness => shown[harness.key] === 'skip');
  const unreadable = harnesses.filter(harness => saved[harness.key]?.kind !== 'mode');
  return (
    <div
      className="flex min-w-0 flex-col gap-3"
      data-onboarding-step="onboarding.permissions"
      data-permissions-defaults=""
    >
      <ChoiceList
        label="What should ferrets do before a risky action?"
        mode="one"
        disabled={writable.length === 0}
        groups={[{ id: 'permissions', label: 'Permissions', options: OPTIONS }]}
        value={writable.length === 0 ? null : autonomous ? 'skip' : 'auto'}
        onChange={next => pick(next as Mode)}
      />
      {skipping.length === 0 ? null : (
        <div
          className="flex min-w-0 flex-col gap-1 text-cell text-muted"
          role="note"
          data-permission-consequence="skip"
        >
          <p className="m-0">
            Runs every command without asking, even deleting files. Only on a machine you would let it wipe.
          </p>
          {skipping.map(harness => (
            <p key={harness.key} className="m-0">
              {harness.label}: <code className="[overflow-wrap:anywhere]">{harness.flag}</code>
            </p>
          ))}
        </div>
      )}
      {unreadable.map(harness => {
        const entry = saved[harness.key];
        return (
          <p key={harness.key} className="m-0 text-cell text-warn" role="alert" data-permissions-unknown={harness.key}>
            {entry?.kind === 'failed'
              ? entry.words
              : `${harness.label}: the current mode is unknown: this page cannot read it safely. Change this at the machine: ${
                  entry?.kind === 'unknown' ? entry.where : harness.file
                }`}
            {entry?.kind === 'failed' ? (
              <>
                {' '}
                <button
                  type="button"
                  className="fy-inline-action"
                  data-permissions-retry={harness.key}
                  onClick={() => {
                    setSaved(null);
                    setAttempt(count => count + 1);
                  }}
                >
                  Try again
                </button>
              </>
            ) : null}
          </p>
        );
      })}
      {first === undefined ? null : (
        <StepDemo>
          <PermissionDemo tool={first.label} mode={shown[first.key] ?? 'skip'} />
        </StepDemo>
      )}
    </div>
  );
}
