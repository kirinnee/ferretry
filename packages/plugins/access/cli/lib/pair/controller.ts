import {
  type DeviceForm,
  invitationRedeemableByAnotherDevice,
  pairingCodeTtlSeconds,
  type PairingCodeMintResponse,
  type PairingMintOutcome,
  pairingMintOutcome,
} from '../../../contract/index.ts';
import { localOnlyNotice, refusalNotice } from '../../shell.ts';
import { hostCanRedeem, renderHostInvitation } from './host-invitation.ts';
import { checkedPairUrl, pairingDaemonHost } from './link.ts';
import type {
  IBrowserOpener,
  IPairClock,
  IPairExit,
  IPairGateway,
  IPairProgress,
  IPairRedirectSweeper,
  IPairScreen,
  IQrEncoder,
  ITerminalSize,
} from './ports.ts';
import {
  PAIR_CHOICES,
  type PairChoice,
  type PairingOffer,
  readChoice,
  renderBrowserRefused,
  renderChoiceQuestion,
  renderCodeAlone,
  renderExpired,
  renderExpiredShort,
  renderInvitation,
  renderLimitedNotApplied,
  renderLinkShort,
  renderNoLinkToOpen,
  renderNoWaitShort,
  renderNotOpenedShort,
  renderOpenedBrowser,
  renderOpeningShort,
  renderPaired,
  renderPairedShort,
  renderQrNoReach,
  renderQrShort,
  renderQrTooNarrow,
  renderRightsShort,
  renderUnconfirmed,
  renderWaiting,
  renderWaitingShort,
} from './render.ts';
import { qrFitsTerminal } from './qr.ts';

/**
 * How often the daemon is asked what became of the code.
 *
 * One second, which is also the countdown's tick: two rates would mean a screen that says `0:47` while
 * the answer beside it is three seconds stale. This command runs ON the host, so it is 120 local
 * requests for the whole life of a code.
 */
export const PAIR_POLL_INTERVAL_MS = 1_000;

/**
 * How much longer than the stated window a grant may claim before it is refused.
 *
 * Room for a slow round trip, not for a different policy. A daemon minting long-lived codes has broken
 * the part of the design that makes a shoulder-surfed code worthless, and printing a QR for one would
 * make this command complicit in that rather than a witness to it.
 */
const TTL_TOLERANCE_MS = 30_000;

export interface PairOptions {
  /** Commander sets this `false` for `--no-wait`. */
  readonly wait?: boolean;
  /** Draw the QR at full size, for a camera that will not focus on the compact one. */
  readonly large?: boolean;
  /**
   * Open the pairing link in this host's own browser.
   *
   * For the case the old flow served worst: the daemon and the browser are the
   * SAME machine, so there is nobody to scan anything and the QR was asking the
   * operator to photograph their own screen.
   */
  readonly open?: boolean;
  /** Mint a code whose device can only read the fleet and chat — `fy pair --limited`. */
  readonly limited?: boolean;
  /** Mint a code that pairs a Tail host, not a device — `fy pair --host`. A host has no form: `--phone`/`--laptop` do not apply to it. */
  readonly host?: boolean;
  /** What the device is — `fy pair --phone|--laptop`. Absent says nothing, and the daemon reads a laptop (unlock on). */
  readonly form?: DeviceForm;
  /**
   * Register a worker machine — `fy pair --worker`. The daemon REFUSES it from the host's admin token, with the sentence
   * that names the app; the flag exists so the refusal is that sentence and not "unknown flag". It wins over `--host`: a
   * worker code is never a host code. A worker has no form, so `--worker` beside `--phone`/`--laptop` is sent as written
   * and the daemon refuses the pair.
   */
  readonly worker?: boolean;
  /** `fy pair --link`: the link, and nothing else, without a question. */
  readonly link?: boolean;
  /** `fy pair --qr`: the QR, and nothing else, without a question. */
  readonly qr?: boolean;
  /** `fy pair --code`: a code alone connects no browser; it says so in one line and gives the link. */
  readonly code?: boolean;
}

export interface PairDeps {
  /** Asks one question at the keyboard. Present ONLY when stdin and stdout are both a terminal: absent, nothing is ever asked. */
  readonly ask?: (message: string) => Promise<string>;
  /** Whether stdout is a terminal: only there do `--open` and `--large` use the short screen. */
  readonly interactive: boolean;
  readonly gateway: IPairGateway;
  readonly screen: IPairScreen;
  readonly progress: IPairProgress;
  readonly exit: IPairExit;
  readonly clock: IPairClock;
  readonly qr: IQrEncoder;
  readonly terminal: ITerminalSize;
  /** Opens a URL on this host, for the same-machine case. */
  readonly browser: IBrowserOpener;
  /** Removes the redirect pages a killed `--open` left behind, before a new code is minted. */
  readonly redirectSweeper: IPairRedirectSweeper;
  /** What this binary is called, so every retry hint is a command the operator actually has. */
  readonly binaryName: string;
}

/**
 * Drives `fy pair`.
 *
 * The arc is: mint a code, draw it, then stay and say how it ended. Staying is the point of the command
 * as much as the QR is — the operator is watching for an ending, and a terminal that never acknowledged
 * one leaves them to guess whether pairing worked.
 *
 * THERE IS NO --name. The daemon's mint is bodyless and the DEVICE supplies its own name when it
 * redeems, so a host-side label would have nowhere to go; the name in the success line is the one the
 * device sent.
 *
 * THREE ENDINGS, AND THEY ARE NOT INTERCHANGEABLE. Redeemed, expired-unused, and expired-with-no-answer.
 * The third exists because a daemon that stops answering mid-countdown is not evidence that nobody
 * scanned the code, and saying "nobody used them" there would be a confident report of something this
 * command does not know.
 */
export class PairController {
  constructor(private readonly deps: PairDeps) {}

  async pair(options: PairOptions): Promise<void> {
    // First, before anything can fail: a pairing that cannot reach its daemon should still leave the host clean.
    await this.deps.redirectSweeper.sweep();
    // Asked BEFORE the code is minted (it lives two minutes), so Ctrl-C leaves nothing behind.
    const choice = await this.#choose(options);
    const requestedGrants = options.host === true ? 'host' : options.limited === true ? 'limited' : 'full';
    const mint = await this.deps.gateway.mint(
      requestedGrants,
      options.form,
      options.worker === true ? 'worker' : 'device',
    );
    const remainingMs = this.#lifespan(mint);
    if (options.host === true && options.worker !== true) return await this.#pairHost(mint, remainingMs, options);
    const outcome = pairingMintOutcome(mint);
    if (choice !== undefined) {
      const daemonHost = outcome.kind === 'invitation' ? pairingDaemonHost(outcome.daemonUrl) : undefined;
      return await this.#pairShort(mint, remainingMs, outcome, choice, options, daemonHost);
    }
    const offer = await this.#offer(outcome, options);
    this.deps.screen.write(
      renderInvitation({
        mint,
        offer,
        columns: this.deps.terminal.columns(),
        remainingMs,
        binaryName: this.deps.binaryName,
      }),
    );
    /*
     * THE SAME-MACHINE PATH, ATTEMPTED AND THEN REPORTED HONESTLY.
     *
     * Asked for, never assumed: opening a browser on a host whose operator did
     * not request it is a side effect nobody consented to, and on a shared or
     * headless box it is worse than useless. When it IS asked for and the host
     * cannot do it — no display, an SSH session, a desktop that refuses — the
     * screen already holds the QR and the link, so the honest line is that it
     * did not open and the code is still good. Claiming a browser opened when
     * none did would leave the operator staring at a window that never appears.
     */
    if (options.open === true) {
      this.deps.screen.write(await this.#open(offer));
    }
    // `--no-wait` is for a script that wants the screen and nothing else; there is no one to tell.
    if (options.wait === false) return;
    await this.#watch(
      mint,
      offer.kind,
      offer.kind === 'refusal' ? 'code' : 'link',
      options,
      outcome.kind === 'invitation' ? pairingDaemonHost(outcome.daemonUrl) : undefined,
    );
  }

  /**
   * WHAT THE PERSON WANTS, or `undefined` for the screen of today.
   *
   * The short screen is used when a choice was made: by a flag (`--link`, `--qr`, `--code`, in a pipe too), by the question (only
   * at a terminal, only when none of `--link --qr --code --open --large --host --worker` was given), or by `--open` / `--large` at a
   * terminal. A pipe with none of the new flags gets today's screen byte for byte: scripts read it.
   */
  async #choose(options: PairOptions): Promise<PairChoice | undefined> {
    if (options.host === true || options.worker === true) return undefined;
    if (options.qr === true) return 'qr';
    if (options.link === true || options.code === true) return 'link';
    if (options.large === true) return this.deps.interactive ? 'qr' : undefined;
    if (options.open === true) return this.deps.interactive ? 'link' : undefined;
    const ask = this.deps.ask;
    if (ask === undefined) return undefined;
    let answer = readChoice(await ask(renderChoiceQuestion()));
    // Another answer: asked once more, then the first choice.
    answer ??= readChoice(
      await ask(
        `Please answer ${PAIR_CHOICES.map((_, index) => String(index + 1)).join(' or ')}, or press Enter for 1:`,
      ),
    );
    return answer ?? PAIR_CHOICES[0].key;
  }

  /** The short screen: the question's one answer and then only that, one line about the key, and how it ended. */
  async #pairShort(
    mint: PairingCodeMintResponse,
    remainingMs: number,
    outcome: PairingMintOutcome,
    choice: PairChoice,
    options: PairOptions,
    daemonHost: string | undefined,
  ): Promise<void> {
    const write = (text: string): void => this.deps.screen.write(text);
    const bin = this.deps.binaryName;
    // A problem is one line, said INSTEAD of the thing that cannot work; the pairing was asked for and did not happen.
    const stop = (line: string): void => {
      write(line);
      this.deps.exit.setExitCode(1);
    };
    // A rights matter, judged FIRST and by what the daemon applied: a code that grants more than was asked is never shown, never opened.
    if (options.limited === true && mint.grants !== 'limited') return stop(renderLimitedNotApplied());
    if (outcome.kind === 'refusal') return stop(refusalNotice(outcome.refusal).audience);
    const link = checkedPairUrl(outcome);
    const rights = renderRightsShort(mint);
    if (rights !== undefined) write(rights);
    let shown: 'link' | 'QR' = 'link';
    if (choice === 'qr') {
      if (!invitationRedeemableByAnotherDevice(outcome)) {
        write(renderLinkShort(link, renderQrNoReach()));
      } else {
        const qr = await this.deps.qr.encode(link, options.large === true ? 'large' : 'compact');
        const columns = this.deps.terminal.columns();
        if (columns !== undefined && !qrFitsTerminal(qr, columns)) return stop(renderQrTooNarrow(qr, columns, bin));
        write(renderQrShort(qr));
        shown = 'QR';
      }
    } else if (options.open === true) {
      const opened = await this.deps.browser.open(link);
      write(renderLinkShort(link, opened ? renderOpeningShort() : renderNotOpenedShort()));
    } else if (options.code === true) {
      write(renderLinkShort(link, renderCodeAlone()));
    } else {
      write(renderLinkShort(link));
    }
    if (options.wait === false) return write(renderNoWaitShort(remainingMs));
    const again = `${this.#again(options)} --${shown === 'QR' ? 'qr' : 'link'}`;
    await this.#watch(mint, 'qr', 'link', options, daemonHost, { shown, again });
  }

  /** A host code: the code and the command to type on the other machine, no QR and no link; a sentence alone when no other machine could. */
  async #pairHost(mint: PairingCodeMintResponse, remainingMs: number, options: PairOptions): Promise<void> {
    // The hosted relay is read by the host itself; only a relay the owner wrote down has to be named in the command.
    const ownRelay = mint.discoveredRelayUrl === undefined ? await this.deps.gateway.ownRelay() : undefined;
    this.deps.screen.write(renderHostInvitation(mint, remainingMs, ownRelay));
    // Pairing was asked for and cannot happen, so this ends here with a failure and waits for nobody.
    if (!hostCanRedeem(mint, ownRelay)) return this.deps.exit.setExitCode(1);
    if (options.wait === false) return;
    await this.#watch(mint, 'local-only', 'code', options, undefined);
  }

  /**
   * What this screen can offer, decided from the DAEMON'S answer and never from this host.
   *
   * A QR IS ENCODED ONLY WHEN ANOTHER DEVICE CAN REDEEM IT. `reach: 'local-only'` describes the
   * DIRECT address alone — it is right for a browser on this machine and dead on any other — but a
   * `discoveredRelayUrl` beside it means a different device can still redeem this link, because the
   * scanning phone reads the same hosted directory advertisement the daemon did and dials that
   * rendezvous itself when loopback fails. `invitationRedeemableByAnotherDevice` is the one place that
   * judgement is made, so this does not re-derive it. Drawing a QR for a direct address alone dead on
   * a phone is the exact failure this command shipped; that case — `local-only`, nothing discoverable
   * — is still the only one that reaches the no-QR offer below.
   *
   * A RELAYED LOCAL-ONLY OFFER CARRIES BOTH. The QR is drawn because the rendezvous makes it
   * redeemable, and `localOnlyNotice` is passed the same address, so the screen also discloses that a
   * rendezvous now sees this exchange's metadata and names the direct-bind upgrade that would need
   * none. THE QR ITSELF NAMES NO RENDEZVOUS: the link is the ordinary `v1` fragment, and the address
   * disclosed here never enters it.
   */
  async #offer(outcome: PairingMintOutcome, options: PairOptions): Promise<PairingOffer> {
    if (outcome.kind === 'refusal') return { kind: 'refusal', notice: refusalNotice(outcome.refusal) };
    const link = checkedPairUrl(outcome);
    if (!invitationRedeemableByAnotherDevice(outcome)) {
      return { kind: 'local-only', link, notice: localOnlyNotice(outcome.daemonUrl) };
    }
    const qr = await this.deps.qr.encode(link, options.large === true ? 'large' : 'compact');
    if (outcome.reach !== 'local-only') return { kind: 'qr', link, qr };
    return { kind: 'qr', link, qr, notice: localOnlyNotice(outcome.daemonUrl, outcome.discoveredRelayUrl) };
  }

  /**
   * `--open`, for the case the QR serves worst: the daemon and the browser are the same machine.
   *
   * IT IS THE WHOLE ANSWER FOR A LOCAL-ONLY ADDRESS — that browser is precisely the one caller such a
   * link is for — so it is attempted there exactly as for a dialable one. With no link there is
   * nothing to attempt, and saying so beats a window that never appears.
   */
  async #open(offer: PairingOffer): Promise<string> {
    if (offer.kind === 'refusal') return renderNoLinkToOpen();
    return (await this.deps.browser.open(offer.link))
      ? renderOpenedBrowser()
      : renderBrowserRefused(this.deps.binaryName);
  }

  /**
   * How long the code has, refusing a mint this command cannot honestly draw.
   *
   * An already-dead code and an implausibly long-lived one are both refused before a QR exists, because
   * the screen's whole claim is that what it shows works for as long as it says.
   */
  #lifespan(mint: PairingCodeMintResponse): number {
    const remaining = Date.parse(mint.expiresAt) - this.deps.clock.now();
    if (!Number.isFinite(remaining) || remaining <= 0) {
      throw new Error('the daemon minted a code that has already expired — check the clock on this host');
    }
    if (remaining > pairingCodeTtlSeconds() * 1_000 + TTL_TOLERANCE_MS) {
      throw new Error(
        `the daemon minted a code that outlives the ${pairingCodeTtlSeconds()}s pairing window — refusing to show it`,
      );
    }
    return remaining;
  }

  /** Count the code down, and say which of the three endings happened. */
  async #watch(
    mint: PairingCodeMintResponse,
    offerKind: PairingOffer['kind'],
    offered: 'link' | 'code',
    options: PairOptions,
    daemonHost: string | undefined,
    short?: { readonly shown: 'link' | 'QR'; readonly again: string },
  ): Promise<void> {
    const deadline = Date.parse(mint.expiresAt);
    let unanswered: string | undefined;
    while (this.deps.clock.now() < deadline) {
      this.deps.progress.start(
        short === undefined
          ? renderWaiting(deadline - this.deps.clock.now(), offerKind)
          : renderWaitingShort(deadline - this.deps.clock.now()),
      );
      try {
        const status = await this.deps.gateway.status(mint.pairingId);
        if (status.status === 'redeemed') {
          this.deps.progress.succeed(
            short === undefined
              ? renderPaired(status.deviceName, mint.daemonName, daemonHost)
              : renderPairedShort(status.deviceName, mint.daemonName),
          );
          return;
        }
        if (status.status === 'expired') return this.#died(offered, options, short);
        // A daemon that answers again has cleared the doubt an earlier failure raised.
        unanswered = undefined;
      } catch (reason) {
        unanswered = reason instanceof Error ? reason.message : 'the daemon did not answer';
      }
      await this.deps.clock.sleep(PAIR_POLL_INTERVAL_MS);
    }
    if (unanswered === undefined) return this.#died(offered, options, short);
    this.deps.progress.fail(renderUnconfirmed(unanswered, this.#again(options)));
    this.deps.exit.setExitCode(1);
  }

  /** The command for another code like this one: without its flag, a host or a limited code would come back as a full device code. */
  #again(options: PairOptions): string {
    const kind =
      options.host === true
        ? ' --host'
        : `${options.limited === true ? ' --limited' : ''}${options.form === 'phone' ? ' --phone' : ''}`;
    return `${this.deps.binaryName} pair${kind}`;
  }

  /** The code died unused. A non-zero exit, because pairing is what was asked for and it did not happen. */
  #died(
    offered: 'link' | 'code',
    options: PairOptions,
    short?: { readonly shown: 'link' | 'QR'; readonly again: string },
  ): void {
    this.deps.progress.fail(
      short === undefined ? renderExpired(this.#again(options), offered) : renderExpiredShort(short.again, short.shown),
    );
    this.deps.exit.setExitCode(1);
  }
}
