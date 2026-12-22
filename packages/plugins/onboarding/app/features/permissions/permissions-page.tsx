/**
 * "HOW MUCH MAY FERRETS DO ALONE?": ONE page, ONE question for every harness the person picked, two choices and NOTHING chosen
 * at first (a file that says nothing means Skip, owner !A525, but that is a default and not an answer): "Keep ferrets within
 * limits" (Auto) or "Let ferrets act without asking" (Skip, the harness's never-ask flag). A person answers: the page has no
 * "Skip for now" (the setup flow leaves it out) and the footer's Next is off until a choice is made, with three ways out so nobody
 * is stuck: no file can be read or written (the page says which file and where to change it), or the save was held for the owner
 * (the pick stays, the shared words say so and the next Next goes on); a failed read keeps "Try again". A pick is NOT a write: only
 * the footer's Next writes (`step.commit`, contract rule 8), once per file that changed, against the etag it read; Back never writes.
 * A file the page cannot read safely (its text is withheld, it does not parse, or a change to it waits for the owner) shows its
 * harness as unknown, writes nothing and says where to change it. The dangerous-rm waiver is a separate Settings switch.
 */
import { ChoiceList } from '@ferretry/app';
import { HELD_SAVE_WORDS, type StepHost } from '@ferretry/kernel/contract';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { HeldSave } from '../setup-flow/held-save.ts';
import { WaitLine } from '../setup-flow/wait-line.tsx';
import { type Mode, type PermissionHarness, modeOf, optionsOf, withMode } from './permissions-model.ts';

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

/** A held save: the shared words, then what this page does about it (the held change is not in effect: the file's old setting stays, so nothing changes for the ferrets). */
const HELD_WORDS = `${HELD_SAVE_WORDS} Next goes on; until then nothing changes for your ferrets.`;

/** What a save that did not finish says: why, then what was and was not changed, and what to do. */
const failedWords = (reason: string, written: readonly string[], all: readonly string[]): string => {
  const why =
    reason.trim() === ''
      ? 'This machine did not answer.'
      : /[.!?]$/u.test(reason.trim())
        ? reason.trim()
        : `${reason.trim()}.`;
  if (written.length === 0) return `${why} Nothing was changed. Try Next again.`;
  const left = all.filter(label => !written.includes(label));
  return `${why} ${written.join(' and ')} was changed, ${left.join(' and ')} was not. Try Next again.`;
};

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
  /** The harnesses the person picked that have a permission mode (\`coveredBy\`). */
  readonly harnesses: readonly PermissionHarness[];
  readonly files: PermissionsFiles;
}): ReactNode {
  const [saved, setSaved] = useState<Readonly<Record<string, Saved>> | null>(null);
  /** The choice made on this page (one answer for every tool), \`null\` until a person makes it. */
  const [picked, setPicked] = useState<Mode | null>(null);
  /** The choice whose save was held for the owner: it stays shown, and Next goes on. */
  const [kept, setKept] = useState<Mode | null>(null);
  /** The files whose save was held: they wait for the owner now, which is not a file this page cannot read. */
  const [heldFiles, setHeldFiles] = useState<readonly string[]>([]);
  /** Counts the presses of "Try again": each reads the files once more. */
  const [attempt, setAttempt] = useState(0);
  const host = useRef(step);
  host.current = step;
  /** The save was held for the owner: nothing is written again, and the frame's note (the shared words) must not be cleared by a new registration. */
  const waited = useRef(false);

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

  // A page with no tool that has a permission mode has nothing to ask: it passes itself over on mount, before it draws anything.
  const none = harnesses.length === 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: \`attempt\` is how Try again asks for the read once more.
  useEffect(() => {
    if (none) {
      host.current?.notNeeded();
      return;
    }
    let current = true;
    void load().then(read => {
      if (!current) return;
      setSaved(read);
      host.current?.ready();
    });
    return () => {
      current = false;
    };
  }, [load, attempt, none]);

  const writable = harnesses.filter(harness => saved?.[harness.key]?.kind === 'mode');
  const shown = picked ?? kept;
  /** Next is on once a choice is made, and when there is nothing this page can read or write (nobody is stuck on it). */
  const canGo = saved !== null && (shown !== null || writable.length === 0);

  // The footer's Next waits for the answer: the page holds it with a disabled act that says Next (the ordinary Next comes back with the choice).
  useEffect(() => {
    if (saved === null) return;
    host.current?.act?.(canGo ? null : { label: 'Next', disabled: true, onClick: () => undefined });
  }, [saved, canGo]);
  useEffect(() => () => host.current?.act?.(null), []);

  // What Next saves follows the pick: nothing when every file already says what was picked.
  useEffect(() => {
    if (saved === null || host.current === undefined || waited.current) return;
    const changed =
      picked === null
        ? []
        : harnesses.filter(harness => {
            const entry = saved[harness.key];
            return entry?.kind === 'mode' && entry.mode !== picked;
          });
    if (changed.length === 0) {
      host.current.commit(null);
      return;
    }
    host.current.commit(async () => {
      // A held save is not written again: the next Next goes on.
      if (waited.current) return;
      let held = false;
      const waiting: string[] = [];
      /** The tools whose file was written so far (a refusal says which). */
      const written: string[] = [];
      try {
        for (const harness of changed) {
          const fresh = savedOf(
            await files.read(harness.file).catch((cause: unknown) => {
              throw new Error(sentenceOf(cause));
            }),
          );
          if (fresh.kind !== 'mode') throw new Error(fresh.kind === 'unknown' ? WAITING : fresh.words);
          const outcome = await files
            .write(harness.file, withMode(fresh.file.text, picked as Mode), fresh.file.etag)
            .catch((cause: unknown) => {
              throw new Error(sentenceOf(cause));
            });
          written.push(harness.label);
          if (outcome === 'held') {
            held = true;
            waiting.push(harness.key);
          }
        }
      } catch (cause) {
        throw new Error(
          failedWords(
            cause instanceof Error ? cause.message : '',
            written,
            changed.map(harness => harness.label),
          ),
        );
      }
      waited.current = held;
      setSaved(await load());
      if (held) {
        // The pick stays shown and Next stays on: the change waits for the owner, and the next Next goes on without writing again.
        setHeldFiles(current => [...current, ...waiting]);
        throw new HeldSave(HELD_WORDS);
      }
      setPicked(null);
      setKept(picked);
    });
  }, [harnesses, picked, saved, files, load]);

  if (none) return null;
  if (saved === null)
    return <WaitLine mark="data-permissions-reading">Looking at how your AI tools handle permissions…</WaitLine>;
  const skipping = shown === 'skip' ? writable : [];
  const unreadable = harnesses.filter(
    harness => saved[harness.key]?.kind !== 'mode' && !heldFiles.includes(harness.key),
  );
  return (
    <div
      className="flex min-w-0 flex-col gap-3"
      data-onboarding-step="onboarding.permissions"
      data-permissions-defaults=""
    >
      <ChoiceList
        label="How much may ferrets do alone?"
        mode="one"
        disabled={writable.length === 0}
        groups={[{ id: 'permissions', label: 'Permissions', options: optionsOf(harnesses) }]}
        value={shown}
        onChange={next => setPicked(next as Mode)}
      />
      {skipping.length === 0 ? null : (
        <div
          className="flex min-w-0 flex-col gap-1 text-cell text-muted"
          role="note"
          data-permission-consequence="skip"
        >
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
    </div>
  );
}
