/**
 * "HOW MUCH MAY FERRETS DO ALONE?": ONE page, ONE question for every harness the person picked, two choices and NOTHING chosen at first
 * (a file that says nothing means Skip, owner !A525, but that is a default and not an answer): "Keep ferrets within limits" (Auto) or
 * "Let ferrets act without asking" (Skip, the harness's never-ask flag). The page has no "Skip for now" (the setup flow leaves it out) and
 * its cover's way out says "Decide later".
 *
 * THE ONE MODEL (`permissions-model.ts`): every tool has a STANDING read from its file (`ok` with its mode, `pending`, `invalid`,
 * `unknown`), and the page never believes an old read. Next writes every tool whose standing is not already `ok` with the pick (the same
 * pick that already waits is not sent again; a changed pick is always a new save), then reads ALL files again, after a failed attempt or
 * a lost answer too, and its words come only from that read, per tool. Going on:
 *   - every tool is in effect with the pick: the page is answered (done);
 *   - a change waits for the owner, the device may not configure, or a file does not check: the first Next says so, the next Next with the
 *     same pick goes on and the step is recorded LATER (never done: nothing in effect answers the question);
 *   - the daemon failed or was silent: the page stays with its reason and Try again, and Next works again once the daemon answers;
 *   - no file can be read or written at all: Next goes on, recorded later (the page says which file and where to change it).
 * A pick is NOT a write: only the footer's Next writes (`step.commit`, contract rule 8), against the etag it just read; Back never writes.
 */
import { ChoiceList } from '@ferretry/app';
import { HELD_SAVE_WORDS, type StepHost } from '@ferretry/kernel/contract';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { DecideLaterButton, useStuck } from '../setup-flow/decide-later.tsx';
import { GoOnLater, HeldSave, RetryOrLater } from '../setup-flow/held-save.ts';
import { WaitLine } from '../setup-flow/wait-line.tsx';
import {
  type Item,
  type Mode,
  type PermissionHarness,
  type Standing,
  UNREAD,
  optionsOf,
  outcomeOf,
  planFor,
  plainWords,
  standingLine,
  standingOf,
  verdictOf,
  withMode,
  wordsOf,
} from './permissions-model.ts';

/** The route pair that reads and writes a config file (the kernel's: no plugin owns it). */
export interface PermissionsFiles {
  readonly read: (file: string) => Promise<ReadFile>;
  /**
   * Writes the whole text against the etag it was read at; `held` when the owner has to confirm it before it takes effect (`{ held }` carries the etag the held file answered with, when the machine said it). It throws
   * `FileRefused` for an answer that trying again will not change (no right to configure, a file that does not check).
   */
  readonly write: (file: string, text: string, etag: string) => Promise<'applied' | 'held' | { readonly held: string }>;
  /** Settles when every write this machine's client has sent (this visit's or an earlier one's) has ended: nothing true is said about a file before. */
  readonly ended?: () => Promise<void>;
}

/** The daemon answered and said no: asking again with the same words changes nothing. */
export class FileRefused extends Error {
  override readonly name = 'FileRefused';
  /** Pressing Next again can change it (a passkey prompt that was cancelled), unlike a plain no. */
  readonly again: boolean;
  constructor(message: string, again = false) {
    super(message);
    this.again = again;
  }
}

export interface ReadFile {
  readonly text: string;
  readonly etag: string;
  /** Where the file is on the machine, for "Change this at the machine: <file>". */
  readonly where: string;
  /** The daemon did not show the text (it looks like a credential): it must not be written. */
  readonly withheld: boolean;
  /** An earlier change to the file waits for the owner. */
  readonly pending: boolean;
  /** The file does not check: it is not in effect at all. */
  readonly invalid: boolean;
}

/** One tool as the last read left it: the file and its standing, or why the daemon could not give it. */
interface Read {
  readonly file: ReadFile | null;
  readonly standing: Standing;
  /** The daemon's words when the read itself failed (a refused or silent daemon), never for a file that is merely unreadable. */
  readonly failed: string | null;
}
type Reads = Readonly<Record<string, Read>>;

const sentenceOf = (cause: unknown): string => {
  const said = cause instanceof Error ? cause.message.trim() : '';
  return said === '' ? 'This machine did not answer.' : plainWords(said);
};

/**
 * How long one READ may take before it counts as "the machine did not answer" (the app itself gives a link it does not know yet 30 s).
 * A WRITE has no timer: it ends when its call ends (the passkey prompt is inside the same call); "Decide later" is the way out meanwhile.
 */
const READ_WAIT_MS = 30_000;
export const within = <T,>(work: Promise<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('This machine did not answer.')), READ_WAIT_MS);
    work.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      cause => {
        clearTimeout(timer);
        reject(cause);
      },
    );
  });

/** The call itself broke off with no answer from the machine (nothing says whether the file changed): the read after it says. */
export class FileUnanswered extends Error {
  override readonly name = 'FileUnanswered';
}

/** Nothing true can be said about a file while a write to it is still out (this visit's or an earlier one's): the read waits for it. */
const readAll = async (harnesses: readonly PermissionHarness[], files: PermissionsFiles): Promise<Reads> => {
  await files.ended?.();
  return Object.fromEntries(
    await Promise.all(
      harnesses.map(async (harness): Promise<readonly [string, Read]> => {
        try {
          const file = await within(files.read(harness.file));
          return [harness.key, { file, standing: standingOf(file), failed: null }];
        } catch (cause) {
          return [harness.key, { file: null, standing: UNREAD, failed: sentenceOf(cause) }];
        }
      }),
    ),
  );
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
  const [reads, setReads] = useState<Reads | null>(null);
  /** The choice made on this page (one answer for every tool), `null` until a person makes it. */
  const [picked, setPicked] = useState<Mode | null>(null);
  /** Counts the presses of "Try again": each reads the files once more. */
  const [attempt, setAttempt] = useState(0);
  /** Next is writing or reading again: what the files said before is no longer drawn (only a read that follows may speak). */
  const [checking, setChecking] = useState(false);
  /** How many reads in a row left a file unread (a failed daemon): twice offers "Decide later". */
  const [failedReads, setFailedReads] = useState(0);
  const track = useCallback((read: Reads): void => {
    setFailedReads(count => (Object.values(read).some(one => one.failed !== null) ? count + 1 : 0));
  }, []);
  const host = useRef(step);
  host.current = step;
  // Reading holds Next; held for 10 s, or two failed reads in a row, the page offers the one way out (recorded later).
  const stuck = useStuck((reads === null || checking) && harnesses.length > 0, failedReads);
  /** Per tool, the pick its waiting change was sent with (this visit only): the same pick is not sent again. */
  const heldWith = useRef<Record<string, Mode>>({});
  /** What the first Next said (the pick and how each tool ended): the next Next with the same outcome goes on. */
  const told = useRef<string | null>(null);
  /** The pick and outcome the last failed attempt ended with: the same twice offers "Decide later". */
  const failedWith = useRef<string | null>(null);

  // A page with no tool that has a permission mode has nothing to ask: it passes itself over on mount, before it draws anything.
  const none = harnesses.length === 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is how Try again asks for the read once more.
  useEffect(() => {
    if (none) {
      host.current?.notNeeded();
      return;
    }
    let current = true;
    void readAll(harnesses, files).then(read => {
      if (!current) return;
      setReads(read);
      track(read);
      host.current?.ready();
    });
    return () => {
      current = false;
    };
  }, [harnesses, files, attempt, none, track]);

  const tools = harnesses.filter(harness => reads?.[harness.key] !== undefined);
  const stateOf = (key: string): Standing => reads?.[key]?.standing ?? UNREAD;
  const writable = tools.filter(h => stateOf(h.key).state === 'ok' || stateOf(h.key).state === 'pending');
  const failed = tools.filter(h => reads?.[h.key]?.failed != null);
  const allBlocked = reads !== null && tools.length > 0 && writable.length === 0 && failed.length === 0;
  // Back to an answered page: what is in effect is ticked when every tool is `ok` with one mode and this run recorded that answer.
  const modes = tools.map(h => stateOf(h.key));
  const common =
    modes.length > 0 && modes.every(m => m.state === 'ok' && m.mode === modes[0]?.mode) ? modes[0]?.mode : null;
  const remembered = host.current?.segment.permissionAnswer;
  const answered: Mode | null = common != null && remembered === common ? common : null;
  const shown = picked ?? answered;
  // What the run remembers as answered must be what is in effect: when it no longer is (a tool was added, a file changed), the answer is dropped
  // and Back records later instead of leaving an old done standing.
  const forTools = harnesses.map(harness => harness.key).join(',');
  const answeredFor = host.current?.segment.permissionFor;
  useEffect(() => {
    // A tool added or removed since the answer: that answer is not about these tools.
    if (remembered !== undefined && answeredFor !== forTools) host.current?.remember?.({ permissionAnswer: undefined });
    else if (reads !== null && !checking && remembered !== undefined && answered === null)
      host.current?.remember?.({ permissionAnswer: undefined });
  }, [reads, checking, remembered, answered, answeredFor, forTools]);
  const canGo = reads !== null && (shown !== null || allBlocked);

  // The footer's Next waits for the answer (a disabled act that says Next); the ordinary Next comes back with the choice.
  // While the files are being read (first time, Try again) Next is off and nothing else speaks: the footer is never left as it was.
  useEffect(() => {
    host.current?.act?.(reads !== null && canGo ? null : { label: 'Next', disabled: true, onClick: () => undefined });
  }, [reads, canGo]);
  useEffect(() => () => host.current?.act?.(null), []);

  /** What Next does with the pick: written, read again, said. It reads the latest state through the ref, so one registration serves a whole pick. */
  const latest = useRef({ shown, harnesses, files });
  latest.current = { shown, harnesses, files };
  // One object per visit to this page: when the page goes away (Decide later, Back, Go on) it turns `over` and nothing NEW is sent behind
  // the person's back; what is already out may end. A page that comes back is a new visit with its own object, so an old save stays stopped.
  const visit = useRef({ over: false });
  useEffect(() => {
    const mine = { over: false };
    visit.current = mine;
    return () => {
      mine.over = true;
    };
  }, []);
  const attemptNow = useCallback(async (): Promise<void> => {
    const { shown: pick, harnesses: tools, files: api } = latest.current;
    if (pick === null) return;
    const mine = visit.current;
    setChecking(true);
    try {
      const before = await readAll(tools, api);
      const refused: Record<string, { readonly words: string; readonly again: boolean; readonly unanswered: boolean }> =
        {};
      // The etag each held write of THIS press answered with: the old setting is named only while the file still is that held write.
      const heldAt: Record<string, string> = {};
      for (const tool of tools) {
        if (mine.over) return;
        const read = before[tool.key] as Read;
        if (read.file === null || planFor(read.standing, heldWith.current[tool.key], pick) !== 'write') continue;
        try {
          if (mine.over) return;
          const outcome = await api.write(tool.file, withMode(read.file.text, pick), read.file.etag);
          if (outcome !== 'applied') heldWith.current[tool.key] = pick;
          if (typeof outcome === 'object') heldAt[tool.key] = outcome.held;
        } catch (cause) {
          refused[tool.key] = {
            words: sentenceOf(cause),
            again: !(cause instanceof FileRefused) || cause.again,
            unanswered: cause instanceof FileUnanswered,
          };
        }
      }
      // Every word comes from this read, never from what was sent: a failed attempt or a lost answer is read too.
      const after = await readAll(tools, api);
      setReads(after);
      track(after);
      const items: Item[] = tools.map(tool => {
        const was = before[tool.key] as Read;
        const now = after[tool.key] as Read;
        const outcome = now.failed === null ? outcomeOf(now.standing, pick) : 'unknown';
        if (now.standing.state === 'ok') delete heldWith.current[tool.key];
        const said = refused[tool.key];
        return {
          label: tool.label,
          before: was.standing,
          // The old setting is certain only when this press's write was held, the read before was in effect, and the file now is that held write.
          oldStands:
            heldAt[tool.key] !== undefined &&
            was.standing.state === 'ok' &&
            now.standing.state === 'pending' &&
            now.file?.etag === heldAt[tool.key],
          after: now.standing,
          outcome,
          reason: said?.words,
          unanswered: said?.unanswered === true,
          // Trying again can help only when the daemon failed or was silent, or a write was lost; not for an answer that says no.
          retry: now.failed !== null || (outcome === 'unchanged' && (said === undefined || said.again)),
        };
      });
      const verdict = verdictOf(items);
      if (verdict === 'done') {
        told.current = null;
        failedWith.current = null;
        host.current?.remember?.({ permissionAnswer: pick, permissionFor: tools.map(tool => tool.key).join(',') });
        return;
      }
      // This pick did not take: what the run remembers as answered is no longer in effect (Back then records later).
      host.current?.remember?.({ permissionAnswer: undefined });
      const words = wordsOf(items, verdict, HELD_SAVE_WORDS);
      const outcomeKey = `${pick}|${items.map(item => `${item.label}:${item.outcome}:${item.reason ?? ''}`).join(',')}`;
      if (verdict === 'retry') {
        // The same pick failing the same way twice: say it, and offer to decide later (nobody is stuck behind a daemon that cannot write).
        const again = failedWith.current === outcomeKey;
        failedWith.current = outcomeKey;
        throw again ? new RetryOrLater(words) : new Error(words);
      }
      failedWith.current = null;
      if (told.current === outcomeKey) throw new GoOnLater();
      told.current = outcomeKey;
      throw new HeldSave(words);
    } finally {
      setChecking(false);
    }
  }, [track]);

  // One registration per KIND of Next and per pick: the frame clears its note whenever a save is registered, so an attempt (which
  // re-renders the page) must not register again, or the words it just said would vanish.
  const kind = reads === null ? 'none' : shown !== null ? 'attempt' : allBlocked ? 'leave' : 'none';
  // biome-ignore lint/correctness/useExhaustiveDependencies: `shown` is part of the key on purpose: a changed pick is a new save.
  useEffect(() => {
    told.current = null;
    failedWith.current = null;
    if (kind === 'attempt') host.current?.commit(attemptNow);
    else if (kind === 'leave')
      host.current?.commit(async () => {
        throw new GoOnLater();
      });
    else host.current?.commit(null);
  }, [kind, shown, attemptNow]);

  if (none) return null;
  if (reads === null)
    return (
      <>
        <WaitLine mark="data-permissions-reading">Looking at how your AI tools handle permissions…</WaitLine>
        <DecideLaterButton show={stuck} />
      </>
    );
  const skipping = shown === 'skip' ? writable : [];
  const firstFailed = failed[0];
  return (
    <div
      className="flex min-w-0 flex-col gap-3"
      data-onboarding-step="onboarding.permissions"
      data-permissions-defaults=""
    >
      <ChoiceList
        label="How much may ferrets do alone?"
        mode="one"
        disabled={writable.length === 0 || checking}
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
      <div className="flex min-w-0 flex-col gap-1 text-cell text-muted" data-permissions-now="">
        {checking ? (
          <p className="m-0" role="status" data-permissions-checking="">
            Checking what applies…
          </p>
        ) : null}
        {checking ? (
          <p className="m-0">
            <DecideLaterButton show={stuck} />
          </p>
        ) : (
          tools.map(harness => (
            <p key={harness.key} className="m-0" data-permissions-tool={harness.key}>
              {reads[harness.key]?.failed != null
                ? `Could not read what applies for ${harness.label}.`
                : standingLine(harness.label, stateOf(harness.key))}
            </p>
          ))
        )}
      </div>
      {(checking ? [] : tools)
        .filter(
          harness =>
            stateOf(harness.key).state !== 'ok' &&
            stateOf(harness.key).state !== 'pending' &&
            reads[harness.key]?.failed == null,
        )
        .map(harness => (
          <p key={harness.key} className="m-0 text-cell text-warn" role="alert" data-permissions-unknown={harness.key}>
            {`${harness.label}: the current mode is unknown: this page cannot read it safely. Change this at the machine: ${
              reads[harness.key]?.file?.where ?? harness.file
            }`}
          </p>
        ))}
      {firstFailed === undefined || checking ? null : (
        <p className="m-0 text-cell text-warn" role="alert" data-permissions-failed={firstFailed.key}>
          {`${firstFailed.label}: ${reads[firstFailed.key]?.failed ?? ''}`}{' '}
          <button
            type="button"
            className="fy-inline-action"
            data-permissions-retry={firstFailed.key}
            onClick={() => {
              setReads(null);
              setAttempt(count => count + 1);
            }}
          >
            Try again
          </button>{' '}
          <DecideLaterButton show={stuck && !canGo} />
        </p>
      )}
    </div>
  );
}
