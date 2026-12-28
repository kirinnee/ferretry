import { describe, it } from 'bun:test';
import should from 'should';
import { type PairingCodeMintResponse, PairingCodeMintResponseSchema } from '../../../../contract/index.ts';
import {
  PAIR_POLL_INTERVAL_MS,
  PairController,
  type PairDeps,
  type PairOptions,
} from '../../../../cli/lib/pair/controller.ts';
import {
  bentMint,
  CapturingExit,
  CapturingScreen,
  CODE,
  DISCOVERED_RELAY_URL,
  expired,
  FakeClock,
  FixedTerminalSize,
  HOST_MINT,
  LIMITED_MINT,
  LOCAL_ONLY_MINT,
  LOCAL_PAIR_URL,
  MINT,
  MINTED_AT,
  NO_LINK_MINT,
  PAIR_URL,
  PAIRING_ID,
  pending,
  RELAY_LOCAL_ONLY_MINT,
  RELAY_PAIR_URL,
  RecordingBrowserOpener,
  RecordingRedirectSweeper,
  RecordingProgress,
  redeemed,
  ScriptedPairGateway,
  StubQrEncoder,
} from './fixtures';

interface Harness {
  readonly subject: PairController;
  readonly gateway: ScriptedPairGateway;
  readonly screen: CapturingScreen;
  readonly progress: RecordingProgress;
  readonly exit: CapturingExit;
  readonly clock: FakeClock;
  readonly qr: StubQrEncoder;
  readonly browser: RecordingBrowserOpener;
}

function harness(overrides: Partial<PairDeps> = {}, gateway = new ScriptedPairGateway()): Harness {
  const screen = new CapturingScreen();
  const progress = new RecordingProgress();
  const exit = new CapturingExit();
  const clock = new FakeClock();
  const qr = new StubQrEncoder();
  const browser = new RecordingBrowserOpener();
  const deps: PairDeps = {
    gateway,
    screen,
    progress,
    exit,
    clock,
    qr,
    terminal: new FixedTerminalSize(100),
    browser,
    redirectSweeper: new RecordingRedirectSweeper(),
    binaryName: 'fy',
    interactive: false,
    ...overrides,
  };
  return {
    subject: new PairController(deps),
    gateway,
    screen,
    progress,
    exit,
    clock,
    qr,
    browser: (deps.browser as RecordingBrowserOpener) ?? browser,
  };
}

const pair = async (h: Harness, options: PairOptions = {}): Promise<void> => {
  await h.subject.pair(options);
};

describe('fy pair', () => {
  it('should mint bodylessly, draw the daemon-minted link, and ask about it by pairing id', async () => {
    // Arrange
    const gateway = new ScriptedPairGateway([redeemed()]);
    const h = harness({}, gateway);

    // Act
    await pair(h);

    // Assert
    should(gateway.minted).equal(1);
    // The code never addresses anything: the poll carries the pairing id and nothing else.
    should(gateway.polled).eql([PAIRING_ID]);
    should(h.screen.text).containEql(CODE);
    should(h.qr.requests[0]?.value).equal(PAIR_URL);
    should(h.qr.requests[0]?.size).equal('compact');
    should(h.progress.ending).equal(
      'succeed:Pixel is paired with workstation (box.tailnet-abc.ts.net) — it holds its own token now.',
    );
    should(h.exit.code).be.undefined();
  });

  it('should print the name the DEVICE chose, since the host never supplies one', async () => {
    // Arrange
    const h = harness({}, new ScriptedPairGateway([redeemed("Kirin's phone")]));

    // Act
    await pair(h);

    // Assert
    should(h.progress.ending).containEql("Kirin's phone is paired with");
  });

  it('should draw a full-size QR only when asked', async () => {
    // Arrange
    const h = harness({}, new ScriptedPairGateway([expired]));

    // Act
    await pair(h, { large: true });

    // Assert
    should(h.qr.requests[0]?.size).equal('large');
  });

  it('should count the code down once a second and stop the moment it is redeemed', async () => {
    // Arrange — pending for two ticks, then redeemed.
    const gateway = new ScriptedPairGateway([pending, pending, redeemed()]);
    const h = harness({}, gateway);

    // Act
    await pair(h);

    // Assert
    should(h.progress.events.slice(0, 3)).eql([
      'start:Waiting for the scan — 2:00 left',
      'start:Waiting for the scan — 1:59 left',
      'start:Waiting for the scan — 1:58 left',
    ]);
    should(h.clock.slept).eql([PAIR_POLL_INTERVAL_MS, PAIR_POLL_INTERVAL_MS]);
    should(gateway.polled).have.length(3);
  });

  it('should report a code nobody used, and exit non-zero because pairing did not happen', async () => {
    // Arrange
    const h = harness({}, new ScriptedPairGateway([pending, expired]));

    // Act
    await pair(h);

    // Assert
    should(h.progress.ending).equal(
      'fail:The link and its code expired: nobody used them in time. For new ones, run `fy pair`.',
    );
    should(h.exit.code).equal(1);
  });

  it('P105 should report expiry once the deadline passes even while the daemon still says pending', async () => {
    // Arrange — a daemon that never changes its answer; the clock is what ends the wait.
    const h = harness({}, new ScriptedPairGateway([pending]));

    // Act
    await pair(h);

    // Assert
    should(h.gateway.polled).have.length(120);
    should(h.progress.ending).equal(
      'fail:The link and its code expired: nobody used them in time. For new ones, run `fy pair`.',
    );
    should(h.exit.code).equal(1);
  });

  it('should refuse to call an unreachable daemon an unused code', async () => {
    // Arrange — the daemon stops answering and never comes back.
    const h = harness({}, new ScriptedPairGateway([pending, new Error('fetch failed')]));

    // Act
    await pair(h);

    // Assert — damaged state is not empty state: this is the third ending, not the second.
    should(h.progress.ending).startWith(
      'fail:The code has expired and whether anything used it is unknown: fetch failed',
    );
    should(h.progress.ending).not.containEql('nobody used them');
    should(h.exit.code).equal(1);
  });

  it('should clear the doubt when the daemon answers again before the deadline', async () => {
    // Arrange — one failure, then a definite answer.
    const h = harness({}, new ScriptedPairGateway([new Error('connection reset'), pending, expired]));

    // Act
    await pair(h);

    // Assert — a recovered daemon means the ordinary ending, not the unknown one.
    should(h.progress.ending).equal(
      'fail:The link and its code expired: nobody used them in time. For new ones, run `fy pair`.',
    );
  });

  it('should print the screen and leave under --no-wait, with nothing polled', async () => {
    // Arrange
    const h = harness();

    // Act
    await pair(h, { wait: false });

    // Assert
    should(h.screen.writes).have.length(1);
    should(h.gateway.polled).be.empty();
    should(h.progress.events).be.empty();
    should(h.exit.code).be.undefined();
  });

  it('P134 should encode no QR for an address only this machine can dial, and still wait for it to be redeemed', async () => {
    // THE BLOCKER, AT THE COMMAND. A loopback advertisement is the DEFAULT, so this is not an error
    // path: the code is live, the link works for a browser here, and the one thing that must not
    // happen is a QR — a phone that reads it dials itself. Nothing here inspects the address: the
    // daemon said `local-only`, because the device that redeems this is not the one running this.
    const h = harness({}, new ScriptedPairGateway([redeemed()], LOCAL_ONLY_MINT));

    await pair(h);

    should(h.qr.requests).be.empty();
    should(h.screen.text).containEql('Only a browser on this machine can redeem this link');
    const flattened = h.screen.text.replace(/\s+/gu, ' ');
    should(flattened).containEql('a loopback listener');
    should(flattened).containEql('no separate public-address setting yet');
    should(h.screen.text).containEql(CODE);
    // There is nothing to scan on this offer, so the live line must not say there is.
    should(h.progress.events[0]).equal('start:Waiting for the code to be redeemed — 2:00 left');
    // Still the whole command: it waited, and it reported the ending.
    should(h.gateway.polled).eql([PAIRING_ID]);
    should(h.progress.ending).containEql('Pixel is paired with workstation (127.0.0.1:7431)');
    should(h.exit.code).be.undefined();
  });

  it('P71 should draw the QR for a local-only address that dials a discoverable rendezvous, and disclose it', async () => {
    // THE NARROWING THIS TASK ADDS. `reach: 'local-only'` still means the DIRECT address is dead on
    // another device, but a rendezvous the scanning device can DISCOVER for itself means a different
    // device can redeem this link anyway — so the QR belongs on screen, alongside the disclosure that
    // a rendezvous now sees this exchange's metadata.
    const h = harness({}, new ScriptedPairGateway([redeemed()], RELAY_LOCAL_ONLY_MINT));

    await pair(h);

    should(h.qr.requests).have.length(1);
    should(h.qr.requests[0]?.value).equal(RELAY_PAIR_URL);
    // The encoded link is the ordinary fragment: the disclosed address is beside the QR, not in it.
    should(h.qr.requests[0]?.value).not.containEql('relay');
    should(h.screen.text).containEql(DISCOVERED_RELAY_URL);
    should(h.screen.text).containEql('rendezvous');
    // Flattened, since the notice's own word wrap is not what this test is about.
    should(h.screen.text.replace(/\s+/gu, ' ')).containEql('metadata such as timing and sizes');
    // The live line must call it a scan: a QR is genuinely on this screen.
    should(h.progress.events[0]).equal('start:Waiting for the scan — 2:00 left');
    should(h.progress.ending).containEql('Pixel is paired with workstation (127.0.0.1:7431)');
    should(h.exit.code).be.undefined();
  });

  it('should still open a local-only link on this host, which is the one browser it is for', async () => {
    const h = harness({}, new ScriptedPairGateway([redeemed()], LOCAL_ONLY_MINT));

    await pair(h, { open: true });

    should(h.browser.opened).eql([LOCAL_PAIR_URL]);
    should(h.screen.text).containEql('Opened the pairing link in this host’s browser');
  });

  it('P72 should draw nothing to scan when the daemon has no address, and say why without failing', async () => {
    // A wildcard bind hands out nothing. The mint still happened, so the code is real and the command
    // still watches it — refusing here would break a daemon that is serving perfectly.
    const h = harness({}, new ScriptedPairGateway([redeemed()], NO_LINK_MINT));

    await pair(h);

    should(h.qr.requests).be.empty();
    should(h.screen.text).containEql('binds every interface');
    should(h.screen.text).not.containEql('ferretry.pages.dev');
    should(h.screen.text).containEql(CODE);
    should(h.gateway.polled).eql([PAIRING_ID]);
    // A refusal has nothing to scan either, so the live line names what is actually happening.
    should(h.progress.events[0]).equal('start:Waiting for the code to be redeemed — 2:00 left');
    // No address was ever given, so the ending names the daemon and invents nothing.
    should(h.progress.ending).equal('succeed:Pixel is paired with workstation — it holds its own token now.');
  });

  it('should name the same kind of code again when it expired, never a wider one', async () => {
    const h = harness({}, new ScriptedPairGateway([expired]));

    await pair(h, { limited: true, form: 'phone' });

    should(h.progress.ending).equal(
      'fail:The link and its code expired: nobody used them in time. For new ones, run `fy pair --limited --phone`.',
    );
  });

  it('should tell an operator who asked for --open that there was no link to open', async () => {
    const h = harness({}, new ScriptedPairGateway([expired], NO_LINK_MINT));

    await pair(h, { open: true });

    should(h.browser.opened).be.empty();
    should(h.screen.text).containEql('no link to open');
    // No link was shown, so none is said to have expired.
    should(h.progress.ending).equal('fail:The code expired: nobody used it in time. For a new one, run `fy pair`.');
  });

  it('should refuse a mint that is already dead instead of drawing a QR for it', async () => {
    // Arrange — the clock is past the stated expiry.
    const h = harness({ clock: new FakeClock(Date.parse(MINT.expiresAt)) });

    // Act + Assert
    await should(h.subject.pair({})).be.rejectedWith(
      'the daemon minted a code that has already expired — check the clock on this host',
    );
    should(h.screen.writes).be.empty();
  });

  it('P105 should refuse a mint that outlives the pairing window, rather than help publish it', async () => {
    // Arrange — the code claims to live far longer than the design allows.
    const h = harness({ clock: new FakeClock(MINTED_AT - 10 * 60 * 1_000) });

    // Act + Assert
    await should(h.subject.pair({})).be.rejectedWith(/outlives the 120s pairing window/u);
    should(h.screen.writes).be.empty();
  });

  it('should refuse a link the phone would reject, before it becomes a QR', async () => {
    // Arrange — a daemon whose own address carries a reverse-proxy path; the mint schema allows it,
    // the PWA's reader does not.
    const h = harness({}, new ScriptedPairGateway([pending], bentMint({ daemonUrl: 'https://box.ts.net/proxy' })));

    // Act + Assert
    await should(h.subject.pair({})).be.rejectedWith('daemon URL must be an origin without a path');
    should(h.screen.writes).be.empty();
    should(h.qr.requests).be.empty();
  });

  it("should sweep a killed --open's leftover page before it mints, so a failed pairing still leaves the host clean", async () => {
    // A page a SIGKILLed `fy pair --open` left behind holds a dead but real pairing code. Sweeping is the
    // first thing a pairing does, ahead of the mint that can fail, so it happens however the pairing ends.
    const order: string[] = [];
    const sweeper = new RecordingRedirectSweeper(() => order.push('sweep'));
    const gateway = new ScriptedPairGateway([pending], new Error('host-local access required'));
    const mint = gateway.mint.bind(gateway);
    gateway.mint = async grants => {
      order.push('mint');
      return await mint(grants);
    };
    const h = harness({ redirectSweeper: sweeper }, gateway);

    await should(h.subject.pair({})).be.rejectedWith('host-local access required');

    should(sweeper.sweeps).equal(1);
    should(order).eql(['sweep', 'mint']);
  });

  it('should let a mint failure surface, so no screen claims a code that was never issued', async () => {
    // Arrange
    const h = harness({}, new ScriptedPairGateway([pending], new Error('host-local access required')));

    // Act + Assert
    await should(h.subject.pair({})).be.rejectedWith('host-local access required');
    should(h.screen.writes).be.empty();
  });

  it('should carry the daemon’s own refusal sentence, remedy included, to the person who typed the command', async () => {
    // `fy pair` MINTS THROUGH THE DAEMON, so any rule about who may mint is enforced below this command
    // and reported by it: this command and the browser meet ONE rule and read ONE sentence. What this
    // asserts is that the sentence reaches the person, and that nothing draws a code that was never issued.
    // Arrange
    const refusal =
      'this caller may not mint a pairing code. Make the request from this machine, and pairing works again.';
    const h = harness({}, new ScriptedPairGateway([pending], new Error(refusal)));

    // Act + Assert
    await should(h.subject.pair({})).be.rejectedWith(refusal);
    // No QR, no link, no countdown: this command drew nothing at all.
    should(h.screen.writes).be.empty();
    should(h.qr.requests).be.empty();
    should(h.progress.events).be.empty();
  });

  it('should pass the terminal width through, so a narrow window withholds the QR', async () => {
    // Arrange
    const h = harness(
      { terminal: new FixedTerminalSize(20), qr: new StubQrEncoder('█'.repeat(30)) },
      new ScriptedPairGateway([expired]),
    );

    // Act
    await pair(h);

    // Assert
    should(h.screen.text).containEql('it is not drawn');
  });
});

describe('fy pair --open', () => {
  it('says the browser opened, and leaves the code on the screen anyway', async () => {
    const browser = new RecordingBrowserOpener(true);
    const h = harness({ browser });
    await pair(h, { open: true, wait: false });

    h.screen.text.should.match(/Opened the pairing link/);
    // The QR is NOT withdrawn. A reader who asked for --open on a machine that
    // also has a phone nearby may still prefer the phone; taking the code away
    // the moment a window opened would remove a choice for no reason.
    h.screen.text.should.match(/code/);
    browser.opened.should.have.length(1);
  });

  it('reports a host that cannot open one as a fact, not as a failure', async () => {
    // A headless box, an SSH session, a container, a desktop with no handler:
    // all ordinary places to run this. The code is untouched and the QR is
    // still above, so the honest line points at what still works.
    const browser = new RecordingBrowserOpener(false);
    const h = harness({ browser });
    await pair(h, { open: true, wait: false });

    const screen = h.screen.text;
    screen.should.match(/Could not open a browser/);
    screen.should.match(/untouched/);
    screen.should.match(/fy pair/);
    // Nothing about it is an error: the exit status belongs to the pairing.
    should.not.exist(h.exit.code);
  });
});

describe('fy pair --host', () => {
  it('should ask for a host code and print the command to run on the other machine, with no QR and no browser', async () => {
    // Arrange
    const gateway = new ScriptedPairGateway([redeemed('build box')], HOST_MINT);
    const h = harness({}, gateway);

    // Act
    await h.subject.pair({ host: true, open: true });

    // Assert
    should(gateway.mintedWith).eql(['host']);
    const screen = h.screen.writes.join('\n');
    should(screen).containEql('Pair a Tail host');
    should(screen).containEql(
      `fyd tails link ${HOST_MINT.code} --url '${HOST_MINT.daemonUrl}' --fingerprint '${HOST_MINT.daemonId}'`,
    );
    should(screen).not.containEql('--relay');
    should(screen).containEql('no fleet, terminals, browsers, files or secrets');
    should(screen).not.containEql('QR');
    should(h.browser.opened).eql([]);
    should(h.progress.events.join('\n')).containEql('build box is paired');
  });

  it('should name --host again when a host code expired: without it a new code would be for a device', async () => {
    const h = harness({}, new ScriptedPairGateway([expired], HOST_MINT));

    await h.subject.pair({ host: true });

    should(h.progress.ending).equal(
      'fail:The code expired: nobody used it in time. For a new one, run `fy pair --host`.',
    );
    should(h.exit.code).equal(1);
  });

  it.each([
    ['an address only this machine can dial', LOCAL_ONLY_MINT],
    ['no address at all', NO_LINK_MINT],
  ])('should refuse with one sentence and show no code for %s', async (_name, mint) => {
    // Arrange
    const unreachable = PairingCodeMintResponseSchema.parse({ ...mint, grants: 'host' });
    const gateway = new ScriptedPairGateway([redeemed()], unreachable);
    const h = harness({}, gateway);

    // Act
    await h.subject.pair({ host: true });

    // Assert
    const screen = h.screen.writes.join('\n');
    should(screen).containEql('Another machine cannot link to this one');
    should(screen).not.containEql(unreachable.code);
    should(screen).not.containEql('fyd tails link');
    should(h.exit.code).equal(1);
    should(gateway.polled).eql([]);
  });
});

describe('fy pair --host, over a relay', () => {
  const hostMint = (mint: PairingCodeMintResponse) => PairingCodeMintResponseSchema.parse({ ...mint, grants: 'host' });

  async function screenFor(mint: PairingCodeMintResponse, relay?: string) {
    const gateway = new ScriptedPairGateway([redeemed('build box')], hostMint(mint));
    gateway.relay = relay;
    const h = harness({}, gateway);
    await h.subject.pair({ host: true, wait: false });
    return { screen: h.screen.writes.join('\n'), gateway, code: h.exit.code };
  }

  it('should print a command with no address and no relay when the hosted relay carries a loopback daemon', async () => {
    const mint = hostMint(RELAY_LOCAL_ONLY_MINT);

    const { screen, gateway, code } = await screenFor(RELAY_LOCAL_ONLY_MINT);

    // A loopback address would dial the host itself, and the host reads the directory on its own.
    should(screen).containEql(`fyd tails link ${mint.code} --fingerprint '${mint.daemonId}'`);
    should(screen).not.containEql('--url');
    should(screen).not.containEql('--relay');
    should(gateway.relayReads).equal(0);
    should(code).not.equal(1);
  });

  it("should name the owner's own relay, which no directory would tell the host", async () => {
    const mint = hostMint(LOCAL_ONLY_MINT);

    const { screen } = await screenFor(LOCAL_ONLY_MINT, 'wss://own.example');

    should(screen).containEql(
      `fyd tails link ${mint.code} --relay 'wss://own.example' --fingerprint '${mint.daemonId}'`,
    );
    should(screen).not.containEql('--url');
  });

  it('should show no code when the daemon published no address at all, relay or not', async () => {
    const { screen, code } = await screenFor(NO_LINK_MINT, 'wss://own.example');

    should(screen).containEql('Another machine cannot link to this one');
    should(screen).not.containEql('fyd tails link');
    should(code).equal(1);
  });
});

describe('fy pair --host --worker', () => {
  it('should ask for a WORKER code and never draw a host invitation, whatever the daemon answered', async () => {
    // Arrange: a daemon that (wrongly) answered a host mint, to prove the host path is closed by the flag and not the answer.
    const gateway = new ScriptedPairGateway([redeemed('build box')], HOST_MINT);
    const h = harness({}, gateway);

    // Act
    await h.subject.pair({ host: true, worker: true, wait: false });

    // Assert
    should(gateway.mintedKinds).eql(['worker']);
    should(h.screen.writes.join('\n')).not.containEql('Pair a Tail host');
  });
});

describe('fy pair --limited', () => {
  it('should ask the daemon for the limited set and say so before the QR when it is echoed', async () => {
    // Arrange
    const gateway = new ScriptedPairGateway([redeemed()], LIMITED_MINT);
    const h = harness({}, gateway);

    // Act
    await h.subject.pair({ limited: true });

    // Assert
    should(gateway.mintedWith).eql(['limited']);
    const screen = h.screen.writes.join('\n');
    should(screen).containEql('LIMITED:');
    should(screen.indexOf('LIMITED:')).be.below(screen.indexOf('Scan this compact QR:'));
  });

  it('should ask for the full set by default, and never call the device limited', async () => {
    // Arrange
    const gateway = new ScriptedPairGateway([redeemed()]);
    const h = harness({}, gateway);

    // Act
    await h.subject.pair({});

    // Assert
    should(gateway.mintedWith).eql(['full']);
    const screen = h.screen.writes.join('\n');
    should(screen.replace(/\s+/gu, ' ')).containEql(
      'can do anything on this machine once it unlocks it with its passkey',
    );
    should(screen).not.containEql('LIMITED:');
  });
});
