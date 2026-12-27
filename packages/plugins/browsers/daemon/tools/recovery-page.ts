import type { ActRunner } from '@ferretry/kernel/contract';
import type { BrowserLoginFacts, BrowserRecoveryAct } from '../../contract/port.ts';
import { acted, pageTarget, writeAct } from '../pages/acts.ts';
import type { BrowserActGuard, BrowserGuardPage, BrowserSubsystem } from '../pages/service.ts';
import type { PageLifetime } from '../pages/lifetime.ts';
import type { LoginRecoveryAsk } from './recovery.ts';

export type RecoveryBrowser = Pick<BrowserSubsystem, 'status' | 'pageLifetime' | 'actOnPage'>;
export interface RecoverySnapshot {
  readonly facts: BrowserLoginFacts;
  readonly document: string;
  readonly names: readonly string[];
  /** The page's top-level origin as the browser said it in the same read (W1-15); absent when it could not say. */
  readonly top?: string;
  /** The hosts of the top frame and every frame in it, as the browser said it in the same read; absent when it could not say (a sign-in run then types nothing). */
  readonly hosts?: readonly string[];
}
export interface RecoveryControl {
  readonly lifetime: PageLifetime | undefined;
  /** Run recovery evidence checks after protection reads and before the guard's final takeover await. */
  readonly guard: (
    selector: string | undefined,
    revalidate: (page: BrowserGuardPage) => Promise<void>,
  ) => BrowserActGuard | undefined;
  /**
   * Hands the page to the owner. `handedBack` settles when the page is handed back (or closed), if it can tell. It is wrapped
   * in an object because an async function that returned the promise itself would wait for it here.
   */
  readonly handOver: () => Promise<{ readonly handedBack: Settled } | void>;
}

/**
 * How the owner's part ended: `answered` (the card was delivered, or the page handed back), `refused` (refused, expired,
 * cancelled) or `timeout` (the wait hit its cap: nobody answered). Only `answered` lets a recovery go on.
 */
export type Outcome = 'answered' | 'refused' | 'timeout';

/** Settles when whatever the owner was asked to do is over, saying how. It never rejects into a success. */
export type Settled = Promise<Outcome>;

/** A recovery owns the immutable page lifetime, never its reusable name. Every read and press uses the ordinary
 * queued guard and kernel act runner; an asynchronous Accounts decision cannot authorize a replacement document. */
export class RecoveryPage {
  private readonly lifetime;

  constructor(
    private readonly browser: RecoveryBrowser,
    private readonly act: ActRunner,
    private readonly ask: LoginRecoveryAsk,
    private readonly control: RecoveryControl,
  ) {
    this.lifetime = control.lifetime;
  }

  /** The page's live lifetime id, for the host trail: none once the page is gone. */
  get lifetimeId(): string | undefined {
    return this.lifetime?.live === true ? this.lifetime.id : undefined;
  }

  async read(names: readonly string[]): Promise<RecoverySnapshot | undefined> {
    let snapshot: RecoverySnapshot | undefined;
    const answer = await this.act(pageTarget(this.ask.page), 'read', async () => {
      let document: string | undefined;
      let facts: BrowserLoginFacts | undefined;
      let top: string | undefined;
      let hosts: readonly string[] | undefined;
      await this.browser.actOnPage(this.ask.sessionId, this.ask.page, { action: 'read' }, async page => {
        const after = await this.guard(page);
        document = await page.document();
        if (document === undefined) throw new Error('Sign-in recovery cannot verify the live document.');
        facts = await page.login?.(names);
        top = await page.origin?.();
        hosts = await page.hosts?.();
        return async now => {
          await after?.(now);
          await this.live();
          if ((await now.document()) !== document)
            throw new Error('Sign-in recovery document changed during its read.');
        };
      });
      if (facts !== undefined && document !== undefined)
        snapshot = {
          facts,
          document,
          names,
          ...(top === undefined ? {} : { top }),
          ...(hosts === undefined ? {} : { hosts }),
        };
      return { kind: 'content' };
    });
    acted(answer);
    return snapshot;
  }

  async click(step: Extract<BrowserRecoveryAct, { do: 'click' }>, snapshot: RecoverySnapshot): Promise<void> {
    await writeAct(
      this.act,
      pageTarget(this.ask.page),
      'press',
      async () =>
        await this.browser.actOnPage(
          this.ask.sessionId,
          this.ask.page,
          { action: 'click', selector: step.selector },
          async page => await this.guard(page, snapshot, step.selector),
        ),
    );
  }

  async check(snapshot: RecoverySnapshot): Promise<void> {
    acted(
      await this.act(pageTarget(this.ask.page), 'read', async () => {
        await this.browser.actOnPage(
          this.ask.sessionId,
          this.ask.page,
          { action: 'read' },
          async page => await this.guard(page, snapshot),
        );
        return { kind: 'content' };
      }),
    );
  }

  /**
   * The machine's picture of its window now (base64 PNG, W1-17), through the ordinary picture act: the act runner refuses it while
   * a value is held, and the capture paints over every box that holds a secret before a byte leaves the worker. Nothing when it is
   * refused or cannot be taken: a stop is never held up by a missing picture.
   */
  async picture(snapshot: RecoverySnapshot): Promise<string | undefined> {
    let base64 = '';
    try {
      const answer = await this.act(pageTarget(this.ask.page), 'picture', async () => {
        const done = await this.browser.actOnPage(
          this.ask.sessionId,
          this.ask.page,
          { action: 'screenshot', format: 'png' },
          async page => await this.guard(page, snapshot),
        );
        const taken = 'result' in done ? (done.result as { screenshotBase64?: unknown }) : {};
        base64 = typeof taken.screenshotBase64 === 'string' ? taken.screenshotBase64 : '';
        return { kind: 'picture' as const, mime: 'image/png' as const, bytes: Buffer.from(base64, 'base64') };
      });
      return answer.ok && base64 !== '' ? base64 : undefined;
    } catch {
      return undefined;
    }
  }

  async handOver(snapshot: RecoverySnapshot): Promise<{ readonly handedBack: Settled } | void> {
    await this.check(snapshot);
    return await this.control.handOver();
  }

  private async guard(page: BrowserGuardPage, snapshot?: RecoverySnapshot, selector?: string) {
    const guard = this.control.guard(selector, async now => await this.revalidate(now, snapshot));
    if (guard !== undefined) return await guard(page);
    await this.revalidate(page, snapshot);
  }

  private async revalidate(page: BrowserGuardPage, snapshot?: RecoverySnapshot): Promise<void> {
    await this.live();
    if (
      snapshot !== undefined &&
      ((await page.document()) !== snapshot.document || (await page.host?.()) !== new URL(snapshot.facts.url).host)
    )
      throw new Error('Sign-in recovery stopped: the page origin or document changed before the action.');
    if (snapshot !== undefined && JSON.stringify(await page.login?.(snapshot.names)) !== JSON.stringify(snapshot.facts))
      throw new Error('Sign-in recovery stopped: the login or account entry changed before the action.');
  }

  private async live(): Promise<void> {
    if (this.lifetime?.live !== true || this.browser.pageLifetime(this.ask.page) !== this.lifetime)
      throw new Error('Sign-in recovery stopped: the page lifetime ended.');
    const page = (await this.browser.status(this.ask.sessionId)).pages.find(each => each.id === this.ask.page);
    if (page?.identity !== this.ask.identity) throw new Error('Sign-in recovery stopped: the page identity changed.');
  }
}
