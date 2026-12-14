import type { TmuxCommandPort, TmuxCommandResult } from '../../../../daemon/lib/tmux/contracts.ts';

/**
 * A tmux server the tests own.
 *
 * It answers the real command vocabulary the controller emits, and — the part that matters — it
 * MODELS A COMPOSER. Delivery is built entirely on what a later capture shows, so a fake that
 * accepts `send-keys` and returns a fixed frame cannot prove anything about it: every test would
 * pass against a daemon that typed into a modal and pressed Enter into the void.
 *
 * So keys land in a composer, the cursor moves with them, a bracketed paste collapses into the
 * placeholder both harnesses render, and Enter submits whatever is there.
 *
 * Asked for rows WITH attributes (`capture-pane -e -S n -E n`) it draws what a colour terminal does:
 * the prompt glyph styled, an empty composer's placeholder in SGR 2 and typed text plain — or, with
 * `attributes = false`, what a harness started without a colour terminal does: the same rows with no
 * SGR at all.
 *
 * It can also STALL, the way a throttled or napping host does: until `stalledUntilMs` on its virtual
 * clock the harness reads no input and draws nothing, so keys wait in the pty and every frame is the
 * one from before them; once the clock passes it, the waiting keys are read in order. A test drives
 * the clock with `advance`, from the sleep it injects.
 */
export class FakeTmuxServer implements TmuxCommandPort {
  readonly calls: Array<readonly string[]> = [];
  /** Payloads the pane received, in order. */
  readonly submitted: string[] = [];

  alive = true;
  dead = false;
  exitCode: string = '';
  /** Scrollback above the composer. */
  transcript = 'the last frame';
  /** A modal the pane is parked on until a key clears it. */
  modal: string | undefined;
  /** How many modals may be cleared; a modal beyond this one comes straight back. */
  modalsToClear = Number.MAX_SAFE_INTEGER;
  /**
   * Whether the modal takes the composer's place, as Claude's permission prompt does (&B153); by default it is
   * drawn above a still-visible composer, as the startup dialogs are.
   */
  modalReplacesComposer = false;
  /** Captures to serve before the harness finishes booting and draws its prompt. */
  bootCaptures = 0;
  /** True once a submitted payload started a turn. */
  working = false;
  /** What the composer currently holds, as the pane renders it. */
  composer = '';
  /** Local-command mode: Enter consumes the payload without starting a turn. */
  localCommand = false;
  /**
   * What an EMPTY composer draws, with the cursor parked at its start — Codex's rotating
   * `Ask Codex to do anything`, whose words a short message can be made of.
   */
  placeholder = '';
  /** Whether `capture-pane -e` carries SGR; false is a harness that drew without a colour terminal. */
  attributes = true;
  /** A person who typed a draft and pressed Home: the cursor sits at the composer's first column over text. */
  cursorHome = false;
  /**
   * Enters to treat as a NEWLINE instead of a submit: what Codex does with an Enter that arrives
   * inside its paste-burst window, measured on 0.156.1.
   */
  swallowEnters = 0;
  /**
   * What a swallowed Enter leaves in the composer, when a test needs more than the trailing line break it
   * leaves by default — a person who cleared our paste and pasted their own, say (&B153).
   */
  afterSwallow: ((composer: string) => string) | undefined = undefined;
  /**
   * Claude's real chip for a paste with no line break: `[Pasted text #N]`, with no `+N lines` (&B153). Off by
   * default, where every paste draws a count.
   */
  countlessOneLinePaste = false;
  /**
   * Until this virtual time the harness is still starting: Codex 0.166 has taken a submission and parks it under a
   * last line of `Waiting for startup · esc cancel`, so the composer is not the last thing on screen.
   */
  startupWaitUntilMs = 0;
  /** The virtual clock, in milliseconds, which only `advance` moves. */
  nowMs = 0;
  /** Until this virtual time the harness reads nothing typed and draws nothing new. */
  stalledUntilMs = 0;

  private captures = 0;
  /** Keys sent while stalled, still unread in the pty, in the order they were sent. */
  private readonly pty: Array<{ readonly argv: readonly string[] }> = [];
  private pasteCount = 0;
  private readonly buffers = new Map<string, string>();

  /** Moves the virtual clock, and lets a pane that has woken read what was typed while it slept. */
  advance(milliseconds: number): void {
    this.nowMs += milliseconds;
    if (this.nowMs < this.stalledUntilMs) return;
    for (const waiting of this.pty.splice(0)) this.input(waiting.argv);
  }

  async execute(argv: readonly string[], stdin?: string): Promise<TmuxCommandResult> {
    this.calls.push(argv);
    const command = argv[0];
    if ((command === 'send-keys' || command === 'paste-buffer') && this.nowMs < this.stalledUntilMs) {
      // tmux took the keys; the stalled harness has not read them. A paste's buffer is resolved now,
      // as tmux writes its bytes into the pty at once.
      this.pty.push({ argv: command === 'paste-buffer' ? this.pasted(argv) : argv });
      return result('');
    }
    return this.input(argv) ?? (await this.answer(argv, stdin));
  }

  /** What a pane does with keys it has READ: type, press, or paste. Anything else is not input. */
  private input(argv: readonly string[]): TmuxCommandResult | undefined {
    if (argv[0] === 'send-keys') return this.sendKeys(argv);
    if (argv[0] === 'paste-buffer') return this.pasteBuffer(argv);
    if (argv[0] === 'fy-pasted') return this.pastePayload(String(argv[1]));
    return undefined;
  }

  /** A paste whose bytes are already in the pty, held as the payload rather than a buffer name. */
  private pasted(argv: readonly string[]): readonly string[] {
    const name = String(argv[argv.indexOf('-b') + 1]);
    const payload = this.buffers.get(name) ?? '';
    if (argv.includes('-d')) this.buffers.delete(name);
    return ['fy-pasted', payload];
  }

  private async answer(argv: readonly string[], stdin?: string): Promise<TmuxCommandResult> {
    const command = argv[0];
    if (command === 'has-session') return result(this.alive ? '' : 'no such session', this.alive ? 0 : 1);
    if (command === 'new-session') {
      this.alive = true;
      return result('');
    }
    if (command === 'kill-session') {
      this.alive = false;
      return result('');
    }
    if (command === 'display-message') return result(this.metadata());
    // A whole-screen capture with attributes (what a screen reader gets) has no row range; its text is the plain frame.
    if (command === 'capture-pane' && argv.includes('-e') && argv.includes('-S'))
      return result(this.rowsWithAttributes(argv));
    if (command === 'capture-pane') return result(this.frame());
    if (command === 'load-buffer') {
      this.buffers.set(String(argv[2]), stdin ?? '');
      return result('');
    }
    if (command === 'delete-buffer') {
      this.buffers.delete(String(argv[2]));
      return result('');
    }
    return result('');
  }

  /** Which buffers are still held by the server — a leaked payload is a visible one. */
  heldBuffers(): readonly string[] {
    return [...this.buffers.keys()];
  }

  /** The command names received, for asserting a sequence without its arguments. */
  commands(): readonly string[] {
    return this.calls.map(call => call[0] ?? '');
  }

  private sendKeys(argv: readonly string[]): TmuxCommandResult {
    const literal = argv.indexOf('-l');
    if (literal >= 0) {
      this.composer += String(argv[literal + 1]);
      return result('');
    }
    const key = String(argv.at(-1));
    if (this.modal !== undefined) {
      // Arrow keys move within the modal; Enter is what answers it.
      if (key === 'Enter' && this.modalsToClear > 0) {
        this.modalsToClear -= 1;
        this.modal = undefined;
      }
      return result('');
    }
    if (key === 'C-u') this.composer = this.composer.slice(0, this.composer.lastIndexOf('\n') + 1);
    if (key === 'BSpace') this.composer = this.composer.slice(0, -1);
    if (key === 'Enter' && this.composer.length > 0 && this.swallowEnters > 0) {
      this.swallowEnters -= 1;
      this.composer = this.afterSwallow === undefined ? `${this.composer}\n` : this.afterSwallow(this.composer);
      return result('');
    }
    if (key === 'Enter' && this.composer.length > 0) {
      // What the pane RECEIVED, which for a collapsed paste is the payload rather than its placeholder.
      this.submitted.push(this.pastedPayloads.get(this.composer) ?? this.composer.trim());
      this.composer = '';
      this.working = !this.localCommand;
    }
    return result('');
  }

  private pasteBuffer(argv: readonly string[]): TmuxCommandResult {
    const name = String(argv[argv.indexOf('-b') + 1]);
    const payload = this.buffers.get(name);
    if (payload === undefined) return { code: 1, stdout: '', stderr: 'no buffer' };
    if (argv.includes('-d')) this.buffers.delete(name);
    return this.pastePayload(payload);
  }

  /**
   * A paste into a composer that already holds text lands AFTER it, as in a real harness (off by default, where a paste
   * replaces what the composer drew): `inlinePastes` draws its characters, otherwise it collapses to its placeholder.
   */
  appendPastes = false;
  inlinePastes = false;
  /**
   * Draw the composer the way Claude Code does (measured, `tests/fixtures/composer/claude-*`): a flush-left rule above,
   * `❯` and a no-break space before the first line, later lines indented two columns, a rule below and a footer under
   * it — with the cursor right after the last line's text. Off by default, where the composer is one `> ` line block.
   */
  claudeFrame = false;

  private pastePayload(payload: string): TmuxCommandResult {
    if (this.appendPastes && this.composer !== '') {
      const before = this.composer;
      if (this.inlinePastes) this.composer = `${before}${payload}`;
      else {
        this.pasteCount += 1;
        this.composer = `${before} [Pasted text #${this.pasteCount} +${payload.split('\n').length} lines]`;
        this.pastedPayloads.set(this.composer, `${this.pastedPayloads.get(before) ?? before}${payload}`);
      }
      return result('');
    }
    // Both harnesses collapse a bracketed paste and render NONE of its characters.
    this.pasteCount += 1;
    this.composer =
      this.countlessOneLinePaste && !payload.includes('\n')
        ? `[Pasted text #${this.pasteCount}]`
        : `[Pasted text #${this.pasteCount} +${payload.split('\n').length} lines]`;
    this.pastedPayloads.set(this.composer, payload);
    return result('');
  }

  /** Placeholder text back to the payload behind it, since the pane renders none of its characters. */
  private readonly pastedPayloads = new Map<string, string>();

  /** The pane as it renders, one entry per line, with the composer last. */
  private lines(): readonly string[] {
    const rendered = [...this.transcript.split('\n')];
    if (this.modal !== undefined) rendered.push(...this.modal.split('\n'));
    if (this.working) rendered.push('✻ Lollygagging… (34s · ⚒ 2.1k tokens)');
    if (this.nowMs < this.startupWaitUntilMs) return [...rendered, 'Waiting for startup · esc cancel'];
    if (this.modal !== undefined && this.modalReplacesComposer) return rendered;
    if (this.claudeFrame) {
      const [first = '', ...rest] = (this.composer === '' ? this.placeholder : this.composer).split('\n');
      return [...rendered, RULE, `❯\u00a0${first}`, ...rest.map(line => `  ${line}`), RULE, '  ? for shortcuts'];
    }
    return [...rendered, `> ${this.composer === '' ? this.placeholder : this.composer}`];
  }

  /** Where the cursor is drawn: right after the composer's last line, or at its first column for `cursorHome`. */
  cursor(): { readonly x: number; readonly y: number } {
    const rows = this.lines().join('\n').split('\n');
    const y = this.claudeFrame ? rows.length - 3 : rows.length - 1;
    const x =
      this.claudeFrame && this.composer !== ''
        ? [...(rows[y] ?? '')].length
        : 2 + (this.composer.split('\n').at(-1) ?? '').length;
    return { x: this.cursorHome ? 2 : x, y };
  }

  private frame(): string {
    this.captures += 1;
    if (this.captures <= this.bootCaptures) return `${this.transcript}\nLoading model…\n`;
    return `${this.lines().join('\n')}\n`;
  }

  /** Rows `-S` to `-E` of the screen, the way a colour terminal's attributes would draw them. */
  private rowsWithAttributes(argv: readonly string[]): string {
    const first = Number(argv[argv.indexOf('-S') + 1]);
    const last = Number(argv[argv.indexOf('-E') + 1]);
    const drawn = (this.composer === '' ? this.placeholder : this.composer).split('\n').length;
    const composerFrom = this.lines().length - (this.claudeFrame ? drawn + 2 : 1);
    const rows = this.lines()
      .flatMap(line => line.split('\n'))
      .map((row, index) => (this.attributes && index === composerFrom ? this.inked(row) : row));
    return `${rows.slice(first, last + 1).join('\n')}\n`;
  }

  /** The composer's first row drawn with attributes: a styled glyph, then a dim placeholder or plain text. */
  private inked(row: string): string {
    const text = row.slice(2);
    const body = this.composer === '' ? `\u001b[2m${text}\u001b[0m` : text;
    return `\u001b[1m${row.slice(0, 1)}\u001b[0m${row.slice(1, 2)}${body}`;
  }

  /** `#{pane_dead}|#{pane_dead_status}|#{cursor_x}|#{cursor_y}|#{pane_height}|#{pane_width}` */
  private metadata(): string {
    // The cursor sits after whatever the composer holds, which is exactly what keeps a pane with
    // text still in it from reading as an idle prompt.
    const { x, y } = this.cursor();
    return `${this.dead ? 1 : 0}|${this.exitCode}|${x}|${y}|24|80\n`;
  }
}

const RULE = '─'.repeat(40);

function result(stdout: string, code = 0): TmuxCommandResult {
  return { stdout, stderr: '', code };
}
