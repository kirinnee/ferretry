import { describe, it } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import should from 'should';
import {
  COMPOSER_READS,
  ComposerOccupiedError,
  ComposerUnconfirmedError,
  ComposerUnreadableError,
} from '../../../../daemon/adapters/tmux/composer-fill.ts';
import { TmuxPaneQueue } from '../../../../daemon/adapters/tmux/pane-queue.ts';
import type { TmuxCommandPort, TmuxCommandResult } from '../../../../daemon/lib/tmux/contracts.ts';
import { TmuxController } from '../../../../daemon/lib/tmux/controller.ts';
import { FakeTmuxServer } from '../support/fake-tmux-server.ts';

const SESSION = 'fy-session-1';

/**
 * A BUSY pane, modelled the way the two harnesses actually behave mid-turn.
 *
 * The shared `FakeTmuxServer` models an idle pane whose Enter submits, which is the opposite of what
 * this path faces: here the pane is already working, and the whole question is whether the message is
 * being HELD. `enterSubmits: false` is the Codex shape — Enter leaves the text in the composer and
 * renders a queue hint until Tab moves it into the explicit queue.
 */
class BusyPane implements TmuxCommandPort {
  readonly calls: Array<readonly string[]> = [];
  composer = '';
  /** True once the message is in the queue and no longer needs a key. */
  queued = false;
  /** What the harness is holding in its own queue, drawn as a pending block above the composer. */
  pending = '';
  /** Whether the composer ever accepts the text at all. */
  accepts = true;
  /** Seconds on the spinner, which a LIVE busy pane redraws as it ticks. */
  spinnerSeconds = 34;
  /** A person's words joining the composer once the pane has been looked at this often since the fill. */
  joinsAfterLooks: { readonly looks: number; readonly text: string } | undefined;
  /** Claude's slash menu: drawn under the composer's closing rule, the lit row marked `  ❯ /name`. */
  menuBelow: readonly string[] | undefined;
  private looksSinceFill = 0;

  constructor(
    private readonly enterSubmits: boolean,
    /** Whether the pane is visibly working, which is its own proof a queued message will be read. */
    private readonly working = true,
  ) {}

  async execute(argv: readonly string[]): Promise<TmuxCommandResult> {
    this.calls.push(argv);
    const command = argv[0];
    if (command === 'has-session') return ok('');
    if (command === 'display-message' && this.joinsAfterLooks !== undefined && this.composer !== '') {
      if (++this.looksSinceFill > this.joinsAfterLooks.looks) {
        this.composer += this.joinsAfterLooks.text;
        this.joinsAfterLooks = undefined;
      }
    }
    if (command === 'display-message')
      return ok(`0||${2 + this.composer.length}|${this.lines().findIndex(line => /^[>❯] /u.test(line))}|24|80\n`);
    if (command === 'capture-pane') return ok(this.frame());
    if (command === 'send-keys') return this.keys(argv);
    return ok('');
  }

  keysSent(): string[] {
    return this.calls.filter(call => call[0] === 'send-keys' && !call.includes('-l')).map(call => String(call.at(-1)));
  }

  private keys(argv: readonly string[]): TmuxCommandResult {
    const literal = argv.indexOf('-l');
    if (literal >= 0) {
      if (this.accepts) this.composer += String(argv[literal + 1]);
      return ok('');
    }
    const key = String(argv.at(-1));
    if (key === 'C-u') this.composer = '';
    // Enter mid-turn hands the text to the harness's own queue; on the Tab shape only Tab does.
    if ((key === 'Enter' && this.enterSubmits) || key === 'Tab') this.hold();
    return ok('');
  }

  /** The text leaves the composer for the pending block, as Codex 0.145–0.163 were measured to draw it. */
  private hold(): void {
    if (this.composer === '') return;
    this.queued = true;
    this.pending = this.composer;
    this.composer = '';
  }

  lines(): readonly string[] {
    const lines = [this.working ? `✻ Lollygagging… (${this.spinnerSeconds}s · ⚒ 2.1k tokens)` : 'idle'];
    if (this.pending !== '') lines.push('', '• Queued follow-up inputs', `  ↳ ${this.pending}`, '');
    if (this.menuBelow === undefined) lines.push(`> ${this.composer}`);
    else lines.push('─'.repeat(40), `> ${this.composer}`, '─'.repeat(40), ...this.menuBelow);
    // The hint only appears while the composer is genuinely holding something.
    // Codex draws it one blank row below the composer, as every measured version does.
    if (this.composer !== '' && !this.enterSubmits) lines.push('', '  tab to queue message');
    return lines;
  }

  private frame(): string {
    return `${this.lines().join('\n')}\n`;
  }
}

function ok(stdout: string, code = 0): TmuxCommandResult {
  return { stdout, stderr: '', code };
}

/** No real waiting: the loops are bounded by attempts, not by a clock. */
function queue(pane: BusyPane, options = {}) {
  const slept: number[] = [];
  const subject = new TmuxPaneQueue(
    new TmuxController(pane),
    async milliseconds => {
      slept.push(milliseconds);
    },
    options,
  );
  return { subject, slept };
}

describe('tmux pane queue', () => {
  it('should fill the composer, submit, and accept the pane holding the message', async () => {
    // The Claude shape: Enter is enough, and the harness echoes the queued line.
    // Arrange
    const pane = new BusyPane(true);
    const { subject } = queue(pane);

    // Act
    const outcome = await subject.queue(SESSION, 'read the queued brief');

    // Assert
    should(outcome).equal('held');
    should(pane.keysSent()).deepEqual(['Enter']);
    should(pane.queued).be.true();
  });

  it('should ask the caller’s last step once, right before the first key, and type nothing when it refuses', async () => {
    const pane = new BusyPane(true);
    const { subject } = queue(pane);
    const refused = async () => {
      throw new Error('not any more');
    };
    const failure = await subject.queue(SESSION, 'an old message', undefined, refused).catch((error: unknown) => error);
    should((failure as Error).message).equal('not any more');
    should(pane.composer).equal('');
    should(pane.keysSent()).deepEqual([]);

    const seen: string[] = [];
    const allowed = async () => void seen.push(pane.composer);
    should(await subject.queue(SESSION, 'an old message', undefined, allowed)).equal('held');
    should(seen).deepEqual(['']);

    // A composer that holds a person's words is refused before that step: nothing was begun.
    pane.composer = 'my draft';
    pane.queued = false;
    const occupied = await subject
      .queue(SESSION, 'an old message', undefined, allowed)
      .catch((error: unknown) => error);
    should((occupied as Error).name).equal('ComposerOccupiedError');
    should(seen).have.length(1);
  });

  it('should press nothing while an open slash menu would run another command than the one written', async () => {
    // Enter RUNS THE LIT ROW of the menu: a half-typed "/cl" with /clear lit would run /clear.
    const pane = new BusyPane(true);
    pane.menuBelow = [
      '  ❯ /clear                      Clear conversation history',
      '    /compact                    Free up context',
    ];
    const { subject } = queue(pane);

    const failure = await subject.queue(SESSION, '/cl').catch((error: unknown) => error);

    should((failure as Error).name).equal('ComposerUnconfirmedError');
    should((failure as Error).message).match(/lit row is \/clear, not the command written; Enter was not pressed/u);
    should(pane.keysSent()).deepEqual([]);
    should(pane.composer).equal('/cl');
  });

  it('should press Enter once for the command the open menu has lit', async () => {
    const pane = new BusyPane(true);
    pane.menuBelow = ['  ❯ /compact                    Free up context', '    /other                      Another'];
    const { subject } = queue(pane);

    // What the pane proves afterwards is not the question here: that Enter went in, once, is.
    await subject.queue(SESSION, '/compact').catch(() => undefined);

    should(pane.keysSent()).deepEqual(['Enter']);
  });

  it('should send a message that begins with a number, typed into Claude’s own box', async () => {
    // Arrange
    const pane = new BusyPane(true);
    pane.menuBelow = ['  ⏵⏵ bypass permissions on (shift+tab to cycle)'];
    const { subject } = queue(pane);

    // Act — what the pane proves afterwards is not the question here: that Enter went in, once, is.
    await subject.queue(SESSION, '1. Elm, 2. Pear').catch(() => undefined);

    // Assert
    should(pane.keysSent()).deepEqual(['Enter']);
    should(pane.pending).equal('1. Elm, 2. Pear');
  });

  it('should type nothing at a question that ends in a line of dashes, on a wide screen and a narrow one', async () => {
    for (const width of [80, 45]) {
      // Arrange
      const pane = new BusyPane(true);
      pane.lines = () => ['Which one?', '────', '❯ 1. Elm', '  2. Pear', '─'.repeat(width), '  Esc to cancel'];
      const { subject } = queue(pane);

      // Act
      await should(subject.queue(SESSION, 'and one thing more')).be.rejectedWith(ComposerUnreadableError);

      // Assert
      should(pane.calls.some(call => call[0] === 'send-keys')).be.false();
    }
  });

  it('should press nothing when a person typed beside the message after it landed (B144)', async () => {
    const pane = new BusyPane(true);
    pane.joinsAfterLooks = { looks: 1, text: ' and my draft' };
    const { subject } = queue(pane);

    const failure = await subject.queue(SESSION, 'read the queued brief').catch((error: unknown) => error);

    should((failure as Error).name).equal('ComposerUnconfirmedError');
    should(pane.keysSent()).deepEqual([]);
    should(pane.composer).equal('read the queued brief and my draft');
  });

  it('should report a message that left the composer of a working pane as left, never as held', async () => {
    // Enter took the text and the composer is empty, but no queue shows it: Codex 0.163 steers a
    // mid-turn Enter straight into the running turn. That proves the keys were taken, not that the
    // harness is holding it, so nothing calls it queued.
    // Arrange
    const pane = new (class extends BusyPane {
      override async execute(argv: readonly string[]): Promise<TmuxCommandResult> {
        const answer = await super.execute(argv);
        if (argv[0] === 'send-keys' && argv.at(-1) === 'Enter') this.composer = '';
        return answer;
      }
    })(false, true);
    const { subject } = queue(pane);

    // Act / Assert
    should(await subject.queue(SESSION, 'read the queued brief')).equal('left');
  });

  it('should press the queue key only when the pane asks for it', async () => {
    // The Codex shape: Enter does NOT submit mid-turn, so a caller that stopped there would report a
    // message as queued while it sat unsent in the composer.
    // Arrange
    const pane = new BusyPane(false);
    const { subject } = queue(pane);

    // Act
    await subject.queue(SESSION, 'read the queued brief');

    // Assert
    should(pane.keysSent()).deepEqual(['Enter', 'Tab']);
    should(pane.queued).be.true();
  });

  it('should never call a message queued when the pane went idle and Enter simply submitted it', async () => {
    // The pane went idle between the fill and the submit, so Enter submitted the text at a prompt.
    // Reporting `queued` would have the caller wait at a turn boundary the harness already passed, and
    // failing the send would report a submitted message as lost — the transcript decides instead.
    // Arrange
    const pane = new (class extends BusyPane {
      override async execute(argv: readonly string[]): Promise<TmuxCommandResult> {
        const answer = await super.execute(argv);
        if (argv[0] === 'send-keys' && argv.at(-1) === 'Enter') this.composer = '';
        return answer;
      }
    })(false, false);
    const { subject } = queue(pane);

    // Act / Assert
    should(await subject.queue(SESSION, 'read the queued brief')).equal('left');
  });

  it('should report a message the queue key could not move as typed, which no turn end will send', async () => {
    // Arrange — the Tab shape, with a Tab that does not take (measured on 0.156.1 when it arrives
    // inside the paste-burst window): the text is still in the composer after both keys.
    const pane = new (class extends BusyPane {
      override async execute(argv: readonly string[]): Promise<TmuxCommandResult> {
        if (argv[0] !== 'send-keys' || argv.at(-1) !== 'Tab') return await super.execute(argv);
        this.calls.push(argv);
        return ok('');
      }
    })(false);
    const { subject } = queue(pane);

    // Act / Assert
    should(await subject.queue(SESSION, 'read the queued brief')).equal('typed');
    should(pane.keysSent()).deepEqual(['Enter', 'Tab']);
  });

  it('should type nothing into a composer that already holds a draft', async () => {
    // Arrange — the shape that reached Codex as `hihello`: a draft nobody submitted.
    const pane = new BusyPane(true);
    pane.composer = 'hi';
    const { subject } = queue(pane);

    // Act / Assert
    await should(subject.queue(SESSION, 'hello')).be.rejectedWith(ComposerOccupiedError);
    should(pane.calls.some(call => call[0] === 'send-keys')).be.false();
  });

  it('should type nothing into a composer it cannot place, however long it looks', async () => {
    // Arrange — text in the composer and no cursor from tmux: a draft or a placeholder, no frame says.
    const pane = new (class extends BusyPane {
      override async execute(argv: readonly string[]): Promise<TmuxCommandResult> {
        if (argv[0] === 'display-message') {
          this.calls.push(argv);
          return ok('0||||24|80\n');
        }
        return await super.execute(argv);
      }
    })(true);
    pane.composer = 'half a question';
    const { subject, slept } = queue(pane);

    // Act / Assert
    await should(subject.queue(SESSION, 'read the queued brief')).be.rejectedWith(ComposerUnreadableError);
    should(pane.calls.some(call => call[0] === 'send-keys')).be.false();
    should(slept).have.length(COMPOSER_READS - 1, 'looked again a poll apart before refusing');
    should(pane.composer).equal('half a question');
  });

  it('should type once a repaint caught halfway has passed and the composer reads empty', async () => {
    // Arrange — the first frame is mid-repaint: text on the composer row and the cursor elsewhere.
    let repainting = true;
    const pane = new (class extends BusyPane {
      override async execute(argv: readonly string[]): Promise<TmuxCommandResult> {
        if (repainting && (argv[0] === 'display-message' || argv[0] === 'capture-pane')) {
          this.calls.push(argv);
          if (argv[0] === 'capture-pane' && !argv.includes('-S')) repainting = false;
          return ok(
            argv[0] === 'capture-pane' ? '✻ Lollygagging… (34s · ⚒ 2.1k tokens)\n> Lollyga\n' : '0||0|23|24|80\n',
          );
        }
        return await super.execute(argv);
      }
    })(true);
    const { subject } = queue(pane);

    // Act
    const outcome = await subject.queue(SESSION, 'read the queued brief');

    // Assert
    should(outcome).equal('held');
    should(pane.calls.filter(call => call.includes('-l'))).have.length(1);
  });

  it('should never type twice into a busy pane that drew nothing since the keys', async () => {
    // Arrange — a frozen pane: the spinner stopped, and the composer reads empty because nothing was read.
    const pane = new BusyPane(true);
    pane.accepts = false;
    const { subject } = queue(pane);

    // Act / Assert
    await should(subject.queue(SESSION, 'read the queued brief')).be.rejectedWith(ComposerUnconfirmedError);
    should(pane.keysSent()).deepEqual([], 'no Enter on a guess, and nothing erased to make room');
    should(pane.calls.filter(call => call.includes('-l'))).have.length(1);
  });

  it('should give up after a second fill when a live busy pane drops both', async () => {
    // Arrange — the spinner keeps ticking, so the pane is reading input, and the composer stays empty.
    const pane = new (class extends BusyPane {
      override async execute(argv: readonly string[]): Promise<TmuxCommandResult> {
        if (argv[0] === 'capture-pane') this.spinnerSeconds += 1;
        return await super.execute(argv);
      }
    })(true);
    pane.accepts = false;
    const { subject } = queue(pane, { composerAttempts: 2 });

    // Act
    const refused = await subject.queue(SESSION, 'read the queued brief').catch((error: unknown) => error);

    // Assert — typed again only into a composer proven empty, and nothing is ever erased to make room:
    // Claude's `C-u` takes one wrapped row, so a clear-and-retype left a clipped copy and appended another.
    should(refused).be.instanceof(ComposerUnconfirmedError);
    should((refused as ComposerUnconfirmedError).typings).equal(2);
    should(pane.keysSent()).deepEqual([]);
    should(pane.calls.filter(call => call.includes('-l'))).have.length(2);
  });

  it('should report a submit tmux itself refused', async () => {
    // Arrange
    const pane = new BusyPane(true);
    const refusing = new (class extends BusyPane {
      override async execute(argv: readonly string[]): Promise<TmuxCommandResult> {
        const answer = await super.execute(argv);
        return argv[0] === 'send-keys' && argv.at(-1) === 'Enter' ? { code: 1, stdout: '', stderr: 'no pane' } : answer;
      }
    })(true);
    const { subject } = queue(refusing);
    void pane;

    // Act / Assert
    await should(subject.queue(SESSION, 'read the queued brief')).be.rejectedWith(/could not submit into the queue/u);
  });

  it('should submit a collapsed paste it can only recognise by its placeholder', async () => {
    // A multi-line payload renders none of its characters, so a caller that demanded a character echo
    // would clear and retype a message the harness had already taken.
    // Arrange
    const pane = new (class extends BusyPane {
      override async execute(argv: readonly string[]): Promise<TmuxCommandResult> {
        if (argv[0] === 'load-buffer') return ok('');
        if (argv[0] === 'paste-buffer') {
          this.composer = '[Pasted text #1 +3 lines]';
          return ok('');
        }
        return await super.execute(argv);
      }
    })(true);
    const { subject } = queue(pane);

    // Act
    await subject.queue(SESSION, 'line one\nline two\nline three');

    // Assert
    should(pane.queued).be.true();
  });

  it('should submit the countless chip Claude draws for its own one-line paste, as it lands (&B153)', async () => {
    const pane = new (class extends BusyPane {
      override async execute(argv: readonly string[]): Promise<TmuxCommandResult> {
        if (argv[0] === 'load-buffer') return ok('');
        if (argv[0] === 'paste-buffer') {
          this.composer = '[Pasted text #30]';
          return ok('');
        }
        return await super.execute(argv);
      }
    })(true);
    const { subject } = queue(pane);

    await subject.queue(SESSION, `approve — ${'every review thread is answered and CI is green. '.repeat(30)}`);

    should(pane.keysSent()).deepEqual(['Enter']);
    should(pane.queued).be.true();
  });

  /** A busy pane whose one-line paste Claude draws as a countless chip, changed on the capture after it landed. */
  class ChipPane extends BusyPane {
    prompt: readonly string[] = [];
    // One frame is two captures (its text and its colours): the landing frame is the first two showing the chip.
    private capturesShowingChip = 0;
    constructor(private readonly change: (pane: ChipPane) => void) {
      super(true);
    }
    override async execute(argv: readonly string[]): Promise<TmuxCommandResult> {
      if (argv[0] === 'load-buffer') return ok('');
      if (argv[0] === 'paste-buffer') {
        this.composer = '[Pasted text #30]';
        return ok('');
      }
      if (argv[0] === 'capture-pane' && this.composer === '[Pasted text #30]' && ++this.capturesShowingChip === 3)
        this.change(this);
      return await super.execute(argv);
    }
    override lines(): readonly string[] {
      // Claude draws a permission prompt IN PLACE of the composer.
      const lines = super.lines();
      return this.prompt.length === 0 ? lines : [...lines.slice(0, -1), ...this.prompt];
    }
  }
  // The bottom of a real Claude 2.1.281 permission prompt (tests/fixtures/permission-prompts/claude-2.1.281-bash.txt).
  const permissionPrompt = async (): Promise<readonly string[]> =>
    (await readFile(join(import.meta.dir, '../../../fixtures/permission-prompts/claude-2.1.281-bash.txt'), 'utf8'))
      .trimEnd()
      .split('\n')
      .slice(-14);
  const ONE_LINE = `approve — ${'every review thread is answered and CI is green. '.repeat(30)}`;

  it('should never press for a chip replaced between the landing frame and Enter (&B153 review)', async () => {
    const pane = new ChipPane(changed => {
      changed.composer = '[Pasted text #31]';
    });
    const { subject } = queue(pane);

    await should(subject.queue(SESSION, ONE_LINE)).be.rejectedWith(ComposerUnconfirmedError);
    should(pane.keysSent()).be.empty();
  });

  it('should never press Enter into a permission prompt that came up after the paste landed (&B153 review)', async () => {
    const prompt = await permissionPrompt();
    const pane = new ChipPane(changed => {
      changed.prompt = prompt;
    });
    const { subject } = queue(pane);

    await should(subject.queue(SESSION, ONE_LINE)).be.rejectedWith(ComposerUnconfirmedError);
    should(pane.keysSent()).be.empty();
  });
});

describe('tmux pane queue — an early look decides nothing it cannot prove', () => {
  it('should queue the message once when a status blip at 15–60 ms comes long before a busy pane reads its input', async () => {
    // Arrange — a working pane that reads nothing until 8 s, with its status drawn differently from 15 to 60 ms:
    // the old looks never saw the blip and found the message at 8.5 s, inside the 12 s window of a pane that drew nothing.
    const server = new (class extends FakeTmuxServer {
      override advance(milliseconds: number): void {
        super.advance(milliseconds);
        this.transcript =
          this.nowMs >= 15 && this.nowMs < 60 ? 'the last frame\n  ⎿ status: syncing' : 'the last frame';
      }
    })();
    server.working = true;
    server.stalledUntilMs = 8_000;
    const subject = new TmuxPaneQueue(new TmuxController(server), async milliseconds => server.advance(milliseconds));

    // Act
    await subject.queue(SESSION, 'continue');

    // Assert — the blip was no response that shortens the window: the message landed and went, once.
    should(server.submitted).deepEqual(['continue']);
  });
});

describe('tmux pane queue with a send-now chord (Claude Code: C-x C-s)', () => {
  const CHORD = ['C-x', 'C-s'] as const;
  /** A Claude pane mid-turn that takes the chord: the text leaves the composer and the running turn is cut. */
  class ChordPane extends BusyPane {
    readonly submitted: string[] = [];
    /** A pane whose composer ignores the chord (a person rebound it): the text stays typed. */
    ignoresChord = false;
    override async execute(argv: readonly string[]): Promise<TmuxCommandResult> {
      if (argv[0] === 'send-keys' && argv[3] === 'C-x' && argv[4] === 'C-s' && !this.ignoresChord) {
        this.calls.push(argv);
        this.submitted.push(this.composer);
        this.composer = '';
        return ok('');
      }
      return await super.execute(argv);
    }
    chordCalls(): Array<readonly string[]> {
      return this.calls.filter(call => call[0] === 'send-keys' && call.includes('C-x'));
    }
  }

  it('types the text and sends it with the chord as ONE key press, never Enter or Tab', async () => {
    const pane = new ChordPane(true);
    const { subject } = queue(pane);

    const outcome = await subject.queue(SESSION, 'read the queued brief', CHORD);

    should(outcome).equal('left');
    should(pane.submitted).deepEqual(['read the queued brief']);
    should(pane.chordCalls()).deepEqual([['send-keys', '-t', SESSION, 'C-x', 'C-s']]);
    should(pane.keysSent()).deepEqual(['C-s']);
    should(pane.calls.filter(call => call.at(-1) === 'Enter' || call.at(-1) === 'Tab')).deepEqual([]);
  });

  it('never sends a lone C-s, which Claude reads as "stash the draft"', async () => {
    const pane = new ChordPane(true);
    const { subject } = queue(pane);

    await subject.queue(SESSION, 'one', CHORD);

    const lone = pane.calls.filter(call => call[0] === 'send-keys' && call.slice(3).join(' ') === 'C-s');
    should(lone).deepEqual([]);
  });

  it('refuses a chord that is not one a harness may name, before it types anything', async () => {
    const pane = new ChordPane(true);
    const { subject } = queue(pane);

    const failure = await subject.queue(SESSION, 'one', ['C-s'] as never).catch((error: unknown) => error);

    should((failure as Error).message).match(/send-now chord/u);
    should(pane.calls.filter(call => call[0] === 'send-keys')).deepEqual([]);
  });

  it('reports text the chord could not move as typed, which no turn end will send', async () => {
    const pane = new ChordPane(true);
    pane.ignoresChord = true;
    const { subject } = queue(pane);

    should(await subject.queue(SESSION, 'read the queued brief', CHORD)).equal('typed');
    should(pane.composer).equal('read the queued brief');
  });

  it('says so when tmux could not press the chord', async () => {
    const pane = new (class extends ChordPane {
      override async execute(argv: readonly string[]): Promise<TmuxCommandResult> {
        if (argv[0] === 'send-keys' && argv[3] === 'C-x') return ok('', 1);
        return await super.execute(argv);
      }
    })(true);
    const { subject } = queue(pane);

    const failure = await subject.queue(SESSION, 'one', CHORD).catch((error: unknown) => error);

    should((failure as Error).message).match(/could not submit/u);
  });

  it('presses nothing when a person typed beside the message after it landed', async () => {
    const pane = new ChordPane(true);
    pane.joinsAfterLooks = { looks: 1, text: ' and my draft' };
    const { subject } = queue(pane);

    const failure = await subject.queue(SESSION, 'read the queued brief', CHORD).catch((error: unknown) => error);

    should((failure as Error).name).equal('ComposerUnconfirmedError');
    should(pane.chordCalls()).deepEqual([]);
  });

  it('presses nothing when a dialog came up after the fill, as Enter would be an answer to it', async () => {
    const pane = new (class extends ChordPane {
      override lines(): readonly string[] {
        return this.composer === ''
          ? super.lines()
          : [...super.lines(), '', 'Do you want to proceed?', '❯ 1. Yes', '  2. No'];
      }
    })(true);
    const { subject } = queue(pane);

    const failure = await subject.queue(SESSION, 'read the queued brief', CHORD).catch((error: unknown) => error);

    should((failure as Error).name).equal('ComposerUnconfirmedError');
    should(pane.chordCalls()).deepEqual([]);
  });
});
