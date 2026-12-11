import { describe, it } from 'bun:test';
import type { BrowsersApi } from '@ferretry/plugin-browsers/contract';
import should from 'should';
import { absentWhileUnbound, BrowsersCopyGuards } from '../../../../daemon/adapters/secure-copy/index.ts';
import { SecureCopyError } from '../../../../daemon/lib/secure-copy/errors.ts';

/**
 * THE WINDOW WHILE THIS PLUGIN IS STILL BUILDING, through the guards the secure-copy service really holds. The kernel answers
 * `ctx.uses.browsers.current()` by THROWING in that window (host.ts: "an optional port is unbound during build") and by the
 * port afterwards. Ferrets announces every ferret's state as the daemon comes up, and whether that lands inside the window is
 * a matter of timing (the boot's own order decides it), so this pins both sides deterministically instead of leaving the
 * guard's cover to a race: a ferret that ends inside the window is forgotten without a throw, a paste is refused by sentence
 * (not by an error out of the kernel), and the same guards work the moment the port is bound.
 */
function browsersAcrossTheBuild() {
  const dropped: string[] = [];
  let building = true;
  const api = {
    copy: {
      sealed: {
        hold: () => undefined,
        pastedOn: () => undefined,
        drop: (ferret: string) => void dropped.push(ferret),
      },
    },
  } as unknown as BrowsersApi;
  return {
    dropped,
    bind: () => {
      building = false;
    },
    current: (): BrowsersApi | undefined => {
      if (building) throw new TypeError('accounts: an optional port is unbound during build');
      return api;
    },
  };
}

describe('the secure-copy guards across the plugin build', () => {
  it('should forget an ended ferret inside the window without a throw, and drop it through the port once bound', () => {
    const browsers = browsersAcrossTheBuild();
    const guards = new BrowsersCopyGuards(absentWhileUnbound(browsers.current));

    should(() => guards.drop('F1')).not.throw();
    should(browsers.dropped).eql([]);

    browsers.bind();
    guards.drop('F2');
    should(browsers.dropped).eql(['F2']);
  });

  it('should hold nothing and refuse a paste by sentence inside the window, never by the kernel’s error', () => {
    const browsers = browsersAcrossTheBuild();
    const guards = new BrowsersCopyGuards(absentWhileUnbound(browsers.current));

    should(() => guards.hold('F1', 'copy-1', ['https://example.test'], () => undefined)).not.throw();
    let refused: unknown;
    try {
      guards.pastedOn('F1', 'copy-1', ['https://example.test'], () => undefined);
    } catch (error) {
      refused = error;
    }
    should(refused).be.instanceOf(SecureCopyError);
    should((refused as SecureCopyError).code).equal('unavailable');

    browsers.bind();
    should(() => guards.pastedOn('F1', 'copy-1', ['https://example.test'], () => undefined)).not.throw();
  });
});
