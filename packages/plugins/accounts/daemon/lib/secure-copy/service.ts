import { basename, isAbsolute, join } from 'node:path';
import {
  COPY_AFTER_MASK_SECONDS,
  COPY_COMMAND_DEFAULT_TIMEOUT_SECONDS,
  COPY_DEFAULT_LIFETIME_SECONDS,
  COPY_MAX_CAPTURES_PER_HOUR,
  COPY_MAX_LIVE_PER_SESSION,
  COPY_STDERR_MAX_CHARS,
  COPY_VALUE_MAX_BYTES,
  COPY_VALUE_MIN_CHARS,
  type CopyCapture,
  type CopyCommandReport,
  type CopyExposure,
  type CopyMeta,
  type CopyName,
  type CopyOrigin,
  type CopySource,
  type CopyState,
  copyHandle,
  copyMask,
} from '../../../contract/routes/index.ts';
import type { InputSealedPort } from '../vault-inputs.ts';
import { SecureCopyError } from './errors.ts';
import type { CopyPageGuard, CopyPageRead, CopyPorts } from './ports.ts';

/**
 * SECURE COPY: values an agent may name and never read (docs/secure-copy.md).
 *
 * The agent says where a value is; the daemon reads it into this per-session map, masks it from every read
 * from that moment on, and tells the agent only {@link CopyMeta}. Nothing here returns a value: the map has no
 * accessor for one, and a pasted value will leave through the input bridge's one write (a later phase), never
 * through a result.
 *
 * A copy is RAM only. It lapses at its expiry, is let go of when discarded or when its session ends, and a
 * daemon restart forgets every copy. A copy that ended stays listed — without its value — for the after-mask
 * window, so the agent can tell "discarded" and "expired" from "never existed", and is masked for that window
 * too, because it may still be on a screen it was pasted to.
 */

const HOUR_MS = 3_600_000;
const AFTER_MASK_MS = COPY_AFTER_MASK_SECONDS * 1000;
const encoder = new TextEncoder();

interface Entry {
  readonly name: CopyName;
  /** Present while `live`; dropped the moment the copy ends. */
  readonly value?: string;
  readonly from: CopyOrigin;
  readonly length: number;
  readonly lines: number;
  readonly capturedAt: number;
  readonly expiresAt: number;
  readonly exposure: CopyExposure;
  readonly state: CopyState;
  readonly uses: number;
  /** When it stopped being live: the after-mask window runs from here. */
  readonly endedAt?: number;
}

/** What a capture answers: the copy, and for a command how it ended. Never the value. */
export interface CopyCaptured {
  readonly copy: CopyMeta;
  readonly command?: CopyCommandReport;
}

/** What the daemon read, before it is held. Module-private: it never leaves this file. */
interface Read {
  readonly value: string;
  readonly from: CopyOrigin;
  /** How a command ended, and its stderr AS IT WAS: masked only once the value is held. Absent for a page. */
  readonly command?: {
    readonly outcome: CopyCommandReport['outcome'];
    readonly exitCode?: number;
    readonly stderr: string;
    readonly stdout: string;
  };
  /** The page and document a page copy was read from: every name the page is known by. */
  readonly page?: { readonly names: readonly string[]; readonly navigationId: string };
}

/**
 * What the CALLER knows about the capture, beside the agent's own request: for a page copy, the documents of that
 * page the agent has already read, screenshotted or evaluated (`exposure.pageReadBeforeCapture`).
 */
export interface CopyCaptureContext {
  /** Asked AFTER the read: a read of the page queued before the copy has recorded its document by then. */
  readonly seen?: () => readonly string[];
  /** Run inside the page's queue before the read: the agent tools' takeover and hold checks. */
  readonly guard?: CopyPageGuard;
}

/** The spellings of a value a reader may meet it in: as read, and with its surrounding white space dropped. */
const spellings = (value: string): readonly string[] =>
  [...new Set([value, value.trimEnd(), value.trim()])].filter(spelling => spelling !== '');

/**
 * Every spelling a reader may meet a value in, for MASKING (the transcript is searched for the value's own
 * spellings only): as read and trimmed; with its white space collapsed to single spaces, as a page snapshot lays
 * text out; each of its lines, collapsed the same way, when long enough to be a value rather than a word on a
 * button ("Done", "Copy"), which masked would leave the agent unable to find it; and each of those as a JSON or
 * YAML string escapes it.
 */
/** The shortest line of a multi-line value masked on its own: a recovery code or a key's line, not a button's word. */
const MASKED_LINE_MIN_CHARS = 8;

const maskSpellings = (value: string): readonly string[] => {
  const collapse = (text: string): string => text.replace(/\s+/gu, ' ').trim();
  const lines = value
    .split(/\r\n|\r|\n/u)
    .map(collapse)
    .filter(line => [...line].length >= MASKED_LINE_MIN_CHARS);
  const plain = [...new Set([...spellings(value), collapse(value), ...lines])];
  return [...new Set([...plain, ...plain.map(each => JSON.stringify(each).slice(1, -1))])].filter(each => each !== '');
};

export class SecureCopyService implements InputSealedPort {
  private readonly copies = new Map<string, Map<CopyName, Entry>>();
  private readonly captures = new Map<string, readonly number[]>();
  /** Names a capture is running for now: taken before anything is awaited, so two captures cannot both pass the checks. */
  private readonly capturing = new Map<string, Set<CopyName>>();

  constructor(private readonly ports: CopyPorts) {}

  /** Reads a value from `source` and holds it as `sealed:<name>`; refuses with a sentence when it cannot. */
  async capture(sessionId: string, request: CopyCapture, context: CopyCaptureContext = {}): Promise<CopyCaptured> {
    this.purge();
    const own = this.copies.get(sessionId);
    const running = this.capturing.get(sessionId) ?? new Set<CopyName>();
    if (own?.get(request.name)?.state === 'live' || running.has(request.name))
      throw new SecureCopyError(
        'conflict',
        `${copyHandle(request.name)} is already live: discard it with secure.discard first, or pick another name.`,
      );
    const live = [...(own?.values() ?? [])].filter(entry => entry.state === 'live').length + running.size;
    if (live >= COPY_MAX_LIVE_PER_SESSION)
      throw new SecureCopyError(
        'capacity',
        `This session already holds ${String(COPY_MAX_LIVE_PER_SESSION)} live copies: discard one with secure.discard first.`,
      );
    const now = this.ports.clock.now();
    const recent = (this.captures.get(sessionId) ?? []).filter(at => at > now - HOUR_MS);
    if (recent.length >= COPY_MAX_CAPTURES_PER_HOUR)
      throw new SecureCopyError(
        'capacity',
        `This session has captured ${String(COPY_MAX_CAPTURES_PER_HOUR)} values in the last hour; wait before capturing another.`,
      );
    // Every attempt counts, a failed one included, so a loop of probing captures is bounded too.
    this.captures.set(sessionId, [...recent, now]);
    running.add(request.name);
    this.capturing.set(sessionId, running);
    try {
      return await this.hold(sessionId, request, context);
    } finally {
      running.delete(request.name);
      if (running.size === 0) this.capturing.delete(sessionId);
    }
  }

  /** Reads the value and holds it: the second half of a capture, run with its name taken. */
  private async hold(sessionId: string, request: CopyCapture, context: CopyCaptureContext): Promise<CopyCaptured> {
    const read = await this.read(sessionId, request, context);
    // Strictly later than the copy this name held before (an ended copy stays listed), so two captures under one name are
    // never one generation, even in one instant of a coarse clock: the capture time is the identity a paste card pins.
    const capturedAt = Math.max(
      this.ports.clock.now(),
      (this.copies.get(sessionId)?.get(request.name)?.capturedAt ?? 0) + 1,
    );
    const expiresAt = capturedAt + (request.expiresInSeconds ?? COPY_DEFAULT_LIFETIME_SECONDS) * 1000;
    // Masked BEFORE anything else is awaited or returned, in every spelling a reader may meet it in: no read after
    // this point can carry the value, whether a program printed it with its newline or without.
    // A page copy was already masked, and its page held, inside the page's queue; this is the same mask again.
    this.mask(sessionId, request.name, read.value, expiresAt + AFTER_MASK_MS);
    const command =
      read.command === undefined
        ? undefined
        : await this.report(read.command, [read.command.stdout, read.value], request.name);
    // A caller that records which documents the agent has read says so; one that records nothing cannot say the agent did
    // NOT read this page, so the copy says it MAY have (the conservative answer: no rule pastes it unasked).
    const pageReadBeforeCapture =
      read.page === undefined
        ? undefined
        : context.seen === undefined
          ? true
          : context.seen().includes(read.page.navigationId);
    const found: readonly ('found' | 'clean' | 'unknown')[] = await Promise.all(
      spellings(read.value).map(async spelling => await this.ports.exposure.transcriptHolds(sessionId, spelling)),
    ).catch(() => ['unknown']);
    const transcript = found.includes('found') ? 'found' : found.includes('unknown') ? 'unknown' : 'clean';
    const entry: Entry = {
      name: request.name,
      value: read.value,
      from: read.from,
      length: [...read.value].length,
      lines: read.value.split(/\r\n|\r|\n/u).length,
      capturedAt,
      expiresAt,
      exposure: {
        transcript,
        ...(pageReadBeforeCapture === undefined ? {} : { pageReadBeforeCapture }),
      },
      state: 'live',
      uses: 0,
    };
    const session = this.copies.get(sessionId) ?? new Map<CopyName, Entry>();
    session.set(request.name, entry);
    this.copies.set(sessionId, session);
    // A copy with no page (a command's) closes no page, but a picture of any page that SHOWS it is withheld while it lives.
    if (read.page === undefined)
      this.ports.guards?.hold(sessionId, request.name, [], () => this.livesUntil(sessionId, request.name, expiresAt));
    return { copy: meta(entry), ...(command === undefined ? {} : { command }) };
  }

  /** Every copy of this session, live or recently ended, oldest first. */
  list(sessionId: string): readonly CopyMeta[] {
    this.purge();
    return [...(this.copies.get(sessionId)?.values() ?? [])]
      .sort((a, b) => a.capturedAt - b.capturedAt)
      .map(entry => meta(entry));
  }

  /** Lets go of a copy's value now; it stays masked for the after-mask window. Discarding an ended copy is a no-op. */
  discard(sessionId: string, name: CopyName): CopyMeta {
    this.purge();
    const entry = this.copies.get(sessionId)?.get(name);
    if (entry === undefined)
      throw new SecureCopyError(
        'not_found',
        `There is no copy named ${copyHandle(name)} in this session (a daemon restart lets go of every copy).`,
      );
    if (entry.state !== 'live') return meta(entry);
    const now = this.ports.clock.now();
    const ended = end(entry, 'discarded', now);
    this.copies.get(sessionId)?.set(name, ended);
    this.ports.masking.retime(sessionId, copyMask(name), now + AFTER_MASK_MS);
    this.ports.pageHolds?.retime(sessionId, name, now + AFTER_MASK_MS);
    return meta(ended);
  }

  /** Ends every copy whose life is over and forgets every one whose after-mask window has passed, in every session. */
  purge(): void {
    const now = this.ports.clock.now();
    for (const [sessionId, session] of this.copies) {
      for (const [name, entry] of session) {
        if (entry.state === 'live' && entry.expiresAt <= now) session.set(name, end(entry, 'expired', now));
        else if (entry.state !== 'live' && (entry.endedAt ?? now) + AFTER_MASK_MS <= now) session.delete(name);
      }
      if (session.size === 0) this.copies.delete(sessionId);
    }
    for (const [sessionId, times] of this.captures) {
      const recent = times.filter(at => at > now - HOUR_MS);
      if (recent.length === 0) this.captures.delete(sessionId);
      else this.captures.set(sessionId, recent);
    }
  }

  /** Lets go of every copy of a session that ended. */
  drop(sessionId: string): void {
    this.copies.delete(sessionId);
    this.captures.delete(sessionId);
    this.ports.pageHolds?.drop(sessionId);
    this.ports.guards?.drop(sessionId);
  }

  /** What the daemon recorded about a LIVE copy, for a paste's card: never the value. */
  describe(sessionId: string, name: CopyName): CopyMeta | undefined {
    this.purge();
    const entry = this.copies.get(sessionId)?.get(name);
    return entry?.state === 'live' ? meta(entry) : undefined;
  }

  /**
   * THE ONE PLACE A COPY'S VALUE LEAVES THIS SERVICE: to the input bridge's single guarded write, for a paste the
   * owner allowed (or approved in advance). It is not on any port a route or an agent tool is given.
   */
  open(sessionId: string, name: CopyName, capturedAt?: string): string | undefined {
    this.purge();
    const entry = this.copies.get(sessionId)?.get(name);
    if (entry?.state !== 'live') return undefined;
    // A card is for ONE capture: a copy discarded and captured again under the name is another value.
    if (capturedAt !== undefined && new Date(entry.capturedAt).toISOString() !== capturedAt) return undefined;
    return entry.value;
  }

  /** A paste of the copy was typed. */
  used(sessionId: string, name: CopyName): void {
    const session = this.copies.get(sessionId);
    const entry = session?.get(name);
    if (session !== undefined && entry !== undefined) session.set(name, { ...entry, uses: entry.uses + 1 });
  }

  /** The sessions that hold a copy now, live or recently ended. */
  sessions(): readonly string[] {
    return [...this.copies.keys()];
  }

  /** How many values are held, for one session or all: a count, so a test can prove one was let go. */
  heldCount(sessionId?: string): number {
    const sessions = sessionId === undefined ? [...this.copies.values()] : [this.copies.get(sessionId)];
    return sessions.reduce(
      (total, session) => total + [...(session?.values() ?? [])].filter(entry => entry.value !== undefined).length,
      0,
    );
  }

  private async read(sessionId: string, request: CopyCapture, context: CopyCaptureContext): Promise<Read> {
    const { source } = request;
    switch (source.kind) {
      case 'command':
        return await this.runCommand(sessionId, request.name, source);
      case 'browser':
        return await this.readPage(sessionId, { ...request, source }, context);
      case 'clipboard':
        return await this.readClipboard(sessionId, { ...request, source }, context);
    }
  }

  /**
   * One element of one of the session's pages: its text, a field's value or one attribute, with the page's and the
   * frame's origin and the document as the browser reported them. The copy's origin is the FRAME's: where the value
   * actually was. White space around the value is dropped, as a page lays text out with it.
   */
  private async readPage(
    sessionId: string,
    request: CopyCapture & { readonly source: Extract<CopySource, { readonly kind: 'browser' }> },
    context: CopyCaptureContext,
  ): Promise<Read> {
    const { source } = request;
    const pages = this.ports.pages;
    if (pages === undefined)
      throw new SecureCopyError('unavailable', 'Copying from a page is not available on this daemon.');
    const target =
      source.ref === undefined
        ? { kind: 'selector' as const, selector: source.selector ?? '' }
        : { kind: 'ref' as const, ref: source.ref };
    const until =
      this.ports.clock.now() + (request.expiresInSeconds ?? COPY_DEFAULT_LIFETIME_SECONDS) * 1000 + AFTER_MASK_MS;
    const read = await pages.read(sessionId, source.key, target, source.read, source.attribute, {
      ...(context.guard === undefined ? {} : { guard: context.guard }),
      // Inside the page's queue, before it moves on: an act queued behind the copy already meets the mask and the
      // hold. A value the copy will refuse is not masked.
      seal: found => this.sealPage(sessionId, request, source.key, found, until),
    });
    if (!read.ok)
      throw new SecureCopyError(
        'bad_request',
        read.reason === 'missing'
          ? 'That element is not on the page (read the page again for a fresh ref); nothing was copied.'
          : read.reason === 'changed'
            ? 'The page moved to another document while it was read; nothing was copied.'
            : 'That element holds nothing to copy; nothing was copied.',
      );
    const problem = pageValueProblem(read.value);
    if (problem !== undefined) throw new SecureCopyError('bad_request', problem);
    return {
      value: read.value.trim(),
      from: {
        kind: 'browser',
        origin: read.frameOrigin,
        surface: source.key,
        // A field's value, or the text of an element anyone may edit, is whatever was typed into it, by the agent
        // too: no rule ever matches it.
        ...(source.read === 'value' || read.editable === true ? { editable: true as const } : {}),
      },
      page: { names: [source.key, read.pageId], navigationId: read.navigationId },
    };
  }

  /**
   * Inside the page's queue, right after a read that found a value, before the queue moves on: the value is masked, and the
   * pages it sits on (the page's origin and its frame's) are closed to an agent's reads and pictures until the copy ends. A
   * value the copy will refuse is neither masked nor guarded.
   */
  private sealPage(
    sessionId: string,
    request: CopyCapture,
    key: string,
    found: Extract<CopyPageRead, { readonly ok: true }>,
    until: number,
  ): void {
    if (pageValueProblem(found.value) !== undefined) return;
    this.mask(sessionId, request.name, found.value, until);
    this.ports.pageHolds?.hold(sessionId, request.name, [key, found.pageId], found.navigationId, until);
    const ends = until - AFTER_MASK_MS;
    this.ports.guards?.hold(sessionId, request.name, [found.origin, found.frameOrigin], () =>
      this.livesUntil(sessionId, request.name, ends),
    );
  }

  /**
   * When a copy ends, while it lives: a copy still being captured lives to `expectedEnd`; one that was sealed lives to its
   * own end; one that was discarded, expired or never was, nothing. Browsers asks this each time, so a discarded copy opens
   * its pages at once.
   */
  private livesUntil(sessionId: string, name: CopyName, expectedEnd: number): number | undefined {
    const entry = this.copies.get(sessionId)?.get(name);
    if (entry?.state === 'live') return entry.expiresAt > this.ports.clock.now() ? entry.expiresAt : undefined;
    return this.capturing.get(sessionId)?.has(name) === true ? expectedEnd : undefined;
  }

  /**
   * A sentence when a paste of this copy into a TERMINAL cannot be made because its scrollback mask has nowhere to live: a mask
   * whose value can still be read is never dropped to make room, so a session that already keeps as many different copies masked
   * as it may refuses one more, until the session ends. Nothing for any other target or a copy it already keeps.
   */
  scrollbackRefusal(sessionId: string, name: CopyName, target: { readonly kind: string }): string | undefined {
    if (target.kind !== 'terminal') return undefined;
    if (!this.ports.masking.scrollbackFull(sessionId, copyMask(name))) return undefined;
    return `Ferretry will not paste ${copyMask(name)} into a terminal: this session already keeps the most pasted values it can mask in terminal history, and a mask is never dropped while the history that shows the value can still be read. Nothing was typed. It ends with the session; type the value yourself, or start a new session.`;
  }

  /**
   * THE PROTECTION A PASTE NEEDS, installed inside the target's own write turn, BEFORE any byte can land, and left on whatever the
   * write comes to (bytes may have landed). Into a TERMINAL the value will be in that terminal's scrollback, which no clock
   * empties: it stays masked for the life of the session, not the copy. Into a PAGE the document (and frame) origins it lands on
   * join the pages the copy keeps closed. It THROWS when it cannot, and then nothing is typed.
   */
  protectPaste(
    sessionId: string,
    name: CopyName,
    target: { readonly kind: string },
    where: { readonly origins: readonly string[] },
    /** The capture the write was opened for: another capture under the name is not this paste's, and is not protected for it. */
    capturedAt?: string,
  ): void {
    const entry = this.copies.get(sessionId)?.get(name);
    if (
      entry?.value === undefined ||
      entry.state !== 'live' ||
      (capturedAt !== undefined && new Date(entry.capturedAt).toISOString() !== capturedAt)
    )
      throw new SecureCopyError(
        'not_found',
        `${copyMask(name)} ended before it could be protected, so nothing was typed.`,
      );
    if (target.kind === 'terminal') {
      const refused = this.scrollbackRefusal(sessionId, name, target);
      if (refused !== undefined) throw new SecureCopyError('unavailable', refused);
      for (const spelling of maskSpellings(entry.value))
        if (!this.ports.masking.holdScrollback(sessionId, spelling, copyMask(name)))
          throw new SecureCopyError(
            'unavailable',
            'Ferretry could not keep this value masked in the terminal history, so nothing was typed.',
          );
      return;
    }
    if (target.kind !== 'page') return;
    const guards = this.ports.guards;
    if (guards === undefined)
      throw new SecureCopyError(
        'unavailable',
        'Ferretry could not guard the page this value goes to, so nothing was typed.',
      );
    guards.pastedOn(sessionId, name, where.origins, () => this.livesUntil(sessionId, name, entry.expiresAt));
  }

  /**
   * What the agent browser's clipboard holds after the agent pressed a page's own Copy button, filed under that page. Read by
   * Browsers' worker in a context of its own and emptied; no agent page is ever granted the clipboard. The value is sealed
   * in the same queue turn as a page read, and refused when it is too short or too long to seal.
   */
  private async readClipboard(
    sessionId: string,
    request: CopyCapture & { readonly source: Extract<CopySource, { readonly kind: 'clipboard' }> },
    context: CopyCaptureContext,
  ): Promise<Read> {
    const { source } = request;
    const pages = this.ports.pages;
    if (pages?.clipboard === undefined)
      throw new SecureCopyError('unavailable', "Copying from a page's clipboard is not available on this daemon.");
    const until =
      this.ports.clock.now() + (request.expiresInSeconds ?? COPY_DEFAULT_LIFETIME_SECONDS) * 1000 + AFTER_MASK_MS;
    const read = await pages.clipboard(sessionId, source.key, {
      ...(context.guard === undefined ? {} : { guard: context.guard }),
      seal: found => this.sealPage(sessionId, request, source.key, found, until),
    });
    if (!read.ok)
      throw new SecureCopyError(
        'bad_request',
        read.reason === 'changed'
          ? 'The page moved to another document while the clipboard was read; nothing was copied.'
          : "The clipboard holds nothing: press the page's own Copy button first, then capture. Nothing was copied.",
      );
    const problem = pageValueProblem(read.value);
    if (problem !== undefined)
      throw new SecureCopyError('bad_request', problem.replace('The element', 'The clipboard'));
    return {
      value: read.value.trim(),
      from: { kind: 'clipboard', origin: read.origin, surface: source.key },
      page: { names: [source.key, read.pageId], navigationId: read.navigationId },
    };
  }

  /** Masks a value in every spelling a reader may meet it in, as the copy's `[sealed:<name>]`, until `until`. */
  private mask(sessionId: string, name: CopyName, value: string, until: number): void {
    for (const spelling of maskSpellings(value))
      this.ports.masking.holdUntil(sessionId, spelling, copyMask(name), until);
  }

  private async runCommand(
    sessionId: string,
    name: CopyName,
    source: Extract<CopySource, { readonly kind: 'command' }>,
  ): Promise<Read> {
    const cwd = await this.workingFolder(sessionId, source.cwd);
    const [program] = source.argv;
    const from: CopyOrigin = { kind: 'command', program: programOf(program ?? '') };
    const outcome = await this.ports.runner.run({
      ferret: sessionId,
      command: source.argv,
      cwd,
      env: {},
      timeoutMs: (source.timeoutSeconds ?? COPY_COMMAND_DEFAULT_TIMEOUT_SECONDS) * 1000,
      // One byte over the cap is enough to know the output did not fit.
      maxOutputBytes: COPY_VALUE_MAX_BYTES + 1,
    });
    const value = source.trim === false ? outcome.stdout : outcome.stdout.trim();
    const why = async (): Promise<string> => {
      const stderr = await this.maskedStderr(outcome.stderr, [outcome.stdout, value], name);
      return stderr === undefined ? '' : ` It said on stderr: ${stderr}`;
    };
    if (outcome.outcome === 'spawn_failed')
      throw new SecureCopyError(
        'bad_request',
        `${from.program ?? 'The program'} could not be started; nothing was copied.`,
      );
    if (outcome.outcome === 'timeout')
      throw new SecureCopyError(
        'upstream_failed',
        `The command ran out of time and was stopped; nothing was copied.${await why()}`,
      );
    if (outcome.exitCode !== 0)
      throw new SecureCopyError(
        'upstream_failed',
        `The command exited with ${String(outcome.exitCode)}; nothing was copied.${await why()}`,
      );
    // stdout's OWN size: a long stderr beside a short token is no reason to refuse it.
    if (encoder.encode(outcome.stdout).length > COPY_VALUE_MAX_BYTES)
      throw new SecureCopyError(
        'bad_request',
        `The command printed more than ${String(COPY_VALUE_MAX_BYTES)} bytes; nothing was copied.`,
      );
    if (value === '')
      throw new SecureCopyError('bad_request', 'The command printed nothing on stdout; nothing was copied.');
    if ([...value.trim()].length < COPY_VALUE_MIN_CHARS)
      throw new SecureCopyError(
        'bad_request',
        `The command printed fewer than ${String(COPY_VALUE_MIN_CHARS)} characters: too short to seal and mask safely; nothing was copied.`,
      );
    return {
      value,
      // Which file printed it, as the runner found it: the owner sees it on the card.
      from:
        outcome.program === undefined
          ? from
          : {
              ...from,
              path: oneLine(outcome.program, 1024),
              ...(outcome.replaceable === true ? { replaceable: true as const } : {}),
            },
      command: {
        outcome: outcome.outcome,
        ...(outcome.exitCode === undefined ? {} : { exitCode: outcome.exitCode }),
        stderr: outcome.stderr,
        stdout: outcome.stdout,
      },
    };
  }

  private async workingFolder(sessionId: string, cwd: string | undefined): Promise<string> {
    if (cwd !== undefined && isAbsolute(cwd)) return cwd;
    const folder = await this.ports.folders.folderOf(sessionId);
    if (folder === undefined)
      throw new SecureCopyError('bad_request', 'This session has no folder of its own: give an absolute cwd.');
    return cwd === undefined ? folder : join(folder, cwd);
  }

  /**
   * stderr with what stdout held masked first, then through the vault redactor, then cut. A redactor that fails
   * withholds the text rather than hand back what it could not check.
   */
  /** How a command that worked ended, for the agent: its stderr masked once the value is held. */
  private async report(
    command: NonNullable<Read['command']>,
    values: readonly string[],
    name: CopyName,
  ): Promise<CopyCommandReport> {
    const stderr = await this.maskedStderr(command.stderr, values, name);
    return {
      outcome: command.outcome,
      ...(command.exitCode === undefined ? {} : { exitCode: command.exitCode }),
      ...(stderr === undefined ? {} : { stderr }),
    };
  }

  private async maskedStderr(stderr: string, values: readonly string[], name: CopyName): Promise<string | undefined> {
    const trimmed = stderr.trim();
    if (trimmed === '') return undefined;
    // Every spelling of the value, longest first: masked whole, and any piece left over withholds the lot.
    const whole = [...new Set(values.flatMap(value => spellings(value)))].sort((a, b) => b.length - a.length);
    const rest = whole.reduce((text, value) => text.replaceAll(value, ' '), trimmed);
    if (whole.some(value => holdsPieceOf(rest, value))) return `[withheld: it held part of ${copyHandle(name)}]`;
    const marker = copyMask(name);
    const masked = whole.reduce((text, value) => text.replaceAll(value, marker), trimmed);
    try {
      const redacted = await this.ports.redact(masked);
      return redacted.length > COPY_STDERR_MAX_CHARS ? `${redacted.slice(0, COPY_STDERR_MAX_CHARS - 1)}…` : redacted;
    } catch {
      return undefined;
    }
  }
}

/** The shortest run of a value that counts as a piece of it. */
const PIECE = 6;

/** Whether `text` holds any run of `value` at least {@link PIECE} characters long (all of a shorter one). */
function holdsPieceOf(text: string, value: string): boolean {
  const characters = [...value];
  if (characters.length <= PIECE) return text.includes(characters.join(''));
  const pieces = new Set<string>();
  for (let at = 0; at + PIECE <= characters.length; at += 1) pieces.add(characters.slice(at, at + PIECE).join(''));
  const scanned = [...text];
  for (let at = 0; at + PIECE <= scanned.length; at += 1)
    if (pieces.has(scanned.slice(at, at + PIECE).join(''))) return true;
  return false;
}

function end(entry: Entry, state: 'discarded' | 'expired', at: number): Entry {
  const { value: _dropped, ...rest } = entry;
  return { ...rest, state, endedAt: at };
}

function meta(entry: Entry): CopyMeta {
  return {
    handle: copyHandle(entry.name),
    name: entry.name,
    from: entry.from,
    length: entry.length,
    lines: entry.lines,
    capturedAt: new Date(entry.capturedAt).toISOString(),
    expiresAt: new Date(entry.expiresAt).toISOString(),
    state: entry.state,
    exposure: entry.exposure,
    uses: entry.uses,
  };
}

/**
 * The program a command copy came from, as a rule matches it. A bare name (`vercel`) is the program the
 * daemon's PATH finds. A name with a slash (`./vercel`, `/tmp/x/vercel`) is kept as written, because it is a
 * file the ferret may have made: it never matches a rule naming `vercel`, and the card shows the path.
 */
function programOf(argv0: string): string {
  return oneLine(argv0.includes('/') ? argv0 : basename(argv0), 64) || 'command';
}

/**
 * A name the agent chose (a file it may have made) as one printable line: a line break, a control or a direction
 * character becomes `?`, so it can neither break the copy's own record nor draw something else on the owner's
 * screen, and a cut ends in `…`.
 */
function oneLine(text: string, maximum: number): string {
  const line = text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '?');
  // A cut is marked, so a long path never passes for one whose file name was simply short.
  return line.length <= maximum ? line : `${line.slice(0, maximum - 1)}…`;
}

/** Why a page value cannot be a copy (too long, or too short to mask safely), or nothing when it can. */
function pageValueProblem(value: string): string | undefined {
  if (encoder.encode(value).length > COPY_VALUE_MAX_BYTES)
    return `The element holds more than ${String(COPY_VALUE_MAX_BYTES)} bytes; nothing was copied.`;
  if ([...value.trim()].length < COPY_VALUE_MIN_CHARS)
    return `The element holds fewer than ${String(COPY_VALUE_MIN_CHARS)} characters: too short to seal and mask safely; nothing was copied.`;
  return undefined;
}
