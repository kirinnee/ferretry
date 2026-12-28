import { describe, expect, it } from 'bun:test';
import { PairController, type PairDeps, type PairOptions } from '../../../../cli/lib/pair/controller.ts';
import {
  CapturingExit,
  CapturingScreen,
  CODE,
  expired,
  FakeClock,
  FixedTerminalSize,
  LIMITED_MINT,
  LOCAL_ONLY_MINT,
  LOCAL_PAIR_URL,
  MINT,
  NO_LINK_MINT,
  PAIR_URL,
  pending,
  RecordingBrowserOpener,
  RecordingProgress,
  RecordingRedirectSweeper,
  redeemed,
  ScriptedPairGateway,
  StubQrEncoder,
} from './fixtures';
import { PairingCodeMintResponseSchema } from '../../../../contract/index.ts';

/** The question and what a person types: the answers are read in order; a question never asked leaves `asked` empty. */
const harness = (
  answers: readonly string[] | undefined,
  gateway = new ScriptedPairGateway([redeemed()]),
  extra: Partial<PairDeps> = {},
) => {
  const screen = new CapturingScreen();
  const progress = new RecordingProgress();
  const exit = new CapturingExit();
  const qr = new StubQrEncoder();
  const browser = new RecordingBrowserOpener();
  const asked: string[] = [];
  const left = [...(answers ?? [])];
  const deps: PairDeps = {
    gateway,
    screen,
    progress,
    exit,
    clock: new FakeClock(),
    qr,
    terminal: new FixedTerminalSize(100),
    browser,
    redirectSweeper: new RecordingRedirectSweeper(),
    binaryName: 'fy',
    interactive: answers !== undefined,
    ...(answers === undefined
      ? {}
      : {
          ask: async (message: string) => {
            asked.push(message);
            return await Promise.resolve(left.shift() ?? '');
          },
        }),
    ...extra,
  };
  const subject = new PairController(deps);
  return {
    run: async (options: PairOptions = {}) => await subject.pair(options),
    gateway,
    screen,
    progress,
    exit,
    qr,
    browser,
    asked,
  };
};

describe('fy pair asks ONE question at a terminal, before anything is minted', () => {
  it('asks for a link or a QR, and Enter is the link', async () => {
    const h = harness(['']);
    await h.run();
    expect(h.asked).toHaveLength(1);
    expect(h.asked[0]).toBe(
      [
        'How do you want to connect?',
        '  1  Link, for a browser on this computer',
        "  2  QR code, for a phone's camera",
        'Choose 1 or 2 [1]:',
      ].join('\n'),
    );
    expect(h.screen.text).toContain(`Open this link:\n\n${PAIR_URL}\n`);
    expect(h.qr.requests).toEqual([]);
  });

  it('nothing is minted before the answer: a question that fails mints nothing', async () => {
    const gateway = new ScriptedPairGateway([redeemed()]);
    const h = harness(['x'], gateway, {
      ask: async () => await Promise.reject(new Error('interrupted')),
    });
    await expect(h.run()).rejects.toThrow('interrupted');
    expect(gateway.minted).toBe(0);
  });

  it('2, qr and "QR code" all draw the QR; words count too', async () => {
    for (const answer of ['2', 'qr', 'QR Code']) {
      const h = harness([answer]);
      await h.run();
      expect(h.screen.text).toContain("Scan this with your phone's camera:");
      expect(h.qr.requests[0]?.value).toBe(PAIR_URL);
    }
    const link = harness(['link']);
    await link.run();
    expect(link.qr.requests).toEqual([]);
  });

  it('another answer is asked once more, then the link', async () => {
    const h = harness(['what', 'still no']);
    await h.run();
    expect(h.asked).toHaveLength(2);
    expect(h.screen.text).toContain('Open this link:');
    const second = harness(['9', '2']);
    await second.run();
    expect(second.screen.text).toContain("Scan this with your phone's camera:");
  });

  it('is not asked when a flag already answers, or for a host or a worker', async () => {
    for (const options of [
      { link: true },
      { qr: true },
      { code: true },
      { open: true },
      { large: true },
      { host: true },
      { worker: true },
    ] as const) {
      const h = harness(['2']);
      await h.run(options);
      expect(h.asked).toEqual([]);
    }
  });
});

describe('the short screen prints only the chosen thing and one line about the key', () => {
  it('the link: the sentence, the link alone, then the ONE live line, then the device and the computer by name', async () => {
    const h = harness(['1'], new ScriptedPairGateway([pending, redeemed('Kirin’s Pixel')]));
    await h.run();
    expect(h.screen.writes).toEqual([`Open this link:\n\n${PAIR_URL}\n`]);
    expect(h.progress.events[0]).toBe('start:Works once, and only for you. Waiting, 2:00 left');
    expect(h.progress.ending).toBe('succeed:Kirin’s Pixel is paired with workstation.');
    for (const gone of ['aloud', 'PAIRING CODE', 'relay', 'LAPTOP', 'passkey'])
      expect(h.screen.text).not.toContain(gone);
    // The code is inside the link and nowhere else: it is not printed on its own.
    expect(h.screen.text.replace(PAIR_URL, '')).not.toContain(CODE);
  });

  it('the QR: one line above it, nothing else', async () => {
    const h = harness(['2']);
    await h.run();
    expect(h.screen.writes).toHaveLength(1);
    expect(h.screen.writes[0]?.startsWith("Scan this with your phone's camera:\n")).toBe(true);
    expect(h.screen.text).not.toContain(PAIR_URL);
  });

  it('--no-wait prints the key line and ends', async () => {
    const h = harness(['1']);
    await h.run({ wait: false });
    expect(h.screen.writes.at(-1)).toBe('Works once, and only for you, for 2:00.');
    expect(h.gateway.polled).toEqual([]);
  });

  it('a link nobody used says so and names the command for a new one', async () => {
    const h = harness(['1'], new ScriptedPairGateway([expired]));
    await h.run();
    expect(h.progress.ending).toBe('fail:The link ran out, nobody used it. For a new one: fy pair --link');
    expect(h.exit.code).toBe(1);
    const qr = harness(['2'], new ScriptedPairGateway([expired], LIMITED_MINT));
    await qr.run({ limited: true });
    expect(qr.progress.ending).toBe('fail:The QR ran out, nobody used it. For a new one: fy pair --limited --qr');
  });

  it('--phone or --limited keep ONE line, by what the daemon applied', async () => {
    const limited = harness(['1'], new ScriptedPairGateway([redeemed()], LIMITED_MINT));
    await limited.run({ limited: true });
    expect(limited.screen.writes[0]).toBe('This device may only read and chat.');
    const phone = harness(
      ['1'],
      new ScriptedPairGateway([redeemed()], PairingCodeMintResponseSchema.parse({ ...MINT, form: 'phone' })),
    );
    await phone.run({ form: 'phone' });
    expect(phone.screen.writes[0]).toBe('This device will not ask for a passkey.');
    // The flag alone says nothing: the daemon's answer decides.
    const ignored = harness(['1']);
    await ignored.run({ form: 'phone' });
    expect(ignored.screen.writes[0]).toContain('Open this link:');
  });

  it('choosing QR never makes it a phone: the form and grants are the same as without it', async () => {
    const h = harness(['2']);
    await h.run();
    expect(h.gateway.mintedWith).toEqual(['full']);
    expect(h.gateway.mintedForm).toEqual([undefined]);
  });
});

describe('a problem is one line, said instead of the thing that cannot work', () => {
  it('a QR when no other device can reach this computer: says so, and gives the link for this computer', async () => {
    const h = harness(['2'], new ScriptedPairGateway([redeemed()], LOCAL_ONLY_MINT));
    await h.run();
    expect(h.qr.requests).toEqual([]);
    expect(h.screen.writes[0]).toBe(
      `No other device can reach this computer, so a QR would not work. The link works in a browser on this computer:\n\n${LOCAL_PAIR_URL}\n`,
    );
    expect(h.screen.text).not.toContain('Open this link:');
  });

  it('a window too narrow for the QR: the columns needed, and fy pair --link; the code is not waited for', async () => {
    const h = harness(['2'], new ScriptedPairGateway([redeemed()]), { terminal: new FixedTerminalSize(2) });
    await h.run();
    expect(h.screen.writes).toEqual([
      'The QR needs 5 columns and this window has 2. Widen it, or run `fy pair --link`.',
    ]);
    expect(h.exit.code).toBe(1);
    expect(h.gateway.polled).toEqual([]);
  });

  it('no address at all: one line, no wait, a failing exit', async () => {
    const h = harness(['1'], new ScriptedPairGateway([redeemed()], NO_LINK_MINT));
    await h.run();
    expect(h.screen.writes).toHaveLength(1);
    expect(h.screen.text).toContain('there is no single address to hand out');
    expect(h.exit.code).toBe(1);
    expect(h.gateway.polled).toEqual([]);
  });

  it('--code: a code alone cannot connect a browser; the line, then the link', async () => {
    const h = harness(undefined);
    await h.run({ code: true });
    expect(h.screen.writes[0]).toBe(`A code alone cannot connect a browser. Use this link, or --qr:\n\n${PAIR_URL}\n`);
    expect(h.screen.text).not.toContain('Open this link:');
    expect(h.asked).toEqual([]);
  });
});

describe('--limited that the daemon did not apply: nothing is shown', () => {
  const SAID =
    'Read and chat only was asked, but this daemon gave full access. No link is shown. Update Ferretry, then try again.';
  const rows: [string, string[] | undefined, PairOptions][] = [
    ['the question (link)', ['1'], { limited: true }],
    ['the question (QR)', ['2'], { limited: true }],
    ['--link', undefined, { limited: true, link: true }],
    ['--qr', undefined, { limited: true, qr: true }],
    ['--code', undefined, { limited: true, code: true }],
    ['--open', undefined, { limited: true, open: true }],
  ];
  for (const [name, answers, options] of rows) {
    it(`${name}: one line, no link, no QR, no browser, no wait, exit 1`, async () => {
      const h = harness(answers, new ScriptedPairGateway([redeemed()], MINT), { interactive: true });
      await h.run(options);
      expect(h.screen.writes).toEqual([SAID]);
      expect(h.screen.text).not.toContain(CODE);
      expect(h.qr.requests).toEqual([]);
      expect(h.browser.opened).toEqual([]);
      expect(h.gateway.polled).toEqual([]);
      expect(h.exit.code).toBe(1);
    });
  }

  it('a daemon that DID apply it shows the link as usual', async () => {
    const h = harness(undefined, new ScriptedPairGateway([redeemed()], LIMITED_MINT));
    await h.run({ limited: true, link: true });
    expect(h.screen.text).toContain(PAIR_URL);
    expect(h.exit.code).toBeUndefined();
  });
});

describe('--open at a terminal', () => {
  it('opens the browser and says one line, then waits', async () => {
    const h = harness(undefined, new ScriptedPairGateway([redeemed()]), { interactive: true });
    await h.run({ open: true });
    expect(h.browser.opened).toEqual([PAIR_URL]);
    // Always the link too: the opener says "opened" before its launcher has failed.
    expect(h.screen.writes).toEqual([`Opening your browser. If nothing opens, use this link:\n\n${PAIR_URL}\n`]);
  });

  it('a browser that would not open: one line why, then the link', async () => {
    const h = harness(undefined, new ScriptedPairGateway([redeemed()]), {
      browser: new RecordingBrowserOpener(false),
      interactive: true,
    });
    await h.run({ open: true });
    expect(h.screen.writes).toEqual([`No browser could be opened here. Use this link:\n\n${PAIR_URL}\n`]);
  });
});

describe('without a terminal the screen is the full one, as it always was', () => {
  it('no question, no short screen: the code, its spelling and the expiry line', async () => {
    const h = harness(undefined);
    await h.run();
    expect(h.asked).toEqual([]);
    expect(h.screen.text).toContain('PAIRING CODE');
    expect(h.screen.text).toContain(CODE);
    expect(h.screen.text).toContain('Expires in 2:00; the code works once.');
    expect(h.progress.events[0]).toBe('start:Waiting for the scan — 2:00 left');
  });

  it('--link, --qr and --code in a pipe give the short form without a question', async () => {
    const h = harness(undefined);
    await h.run({ link: true });
    expect(h.screen.writes[0]).toBe(`Open this link:\n\n${PAIR_URL}\n`);
    const qr = harness(undefined);
    await qr.run({ qr: true });
    expect(qr.screen.text).toContain("Scan this with your phone's camera:");
  });

  it('--large and --open in a pipe keep today’s screen', async () => {
    const large = harness(undefined);
    await large.run({ large: true });
    expect(large.screen.text).toContain('PAIRING CODE');
    expect(large.qr.requests[0]?.size).toBe('large');
    const open = harness(undefined);
    await open.run({ open: true });
    expect(open.screen.text).toContain('PAIRING CODE');
  });
});
