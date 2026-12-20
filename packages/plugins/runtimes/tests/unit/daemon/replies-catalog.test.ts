/**
 * How each runtime's replies are talked to, laid over the runtime list (`daemon/lib/service/replies-catalog.ts`): the runtime
 * file's `channel`, what the harness declares of its protocol and the Live replies switch, all read live with every list.
 */
import { describe, expect, it } from 'bun:test';
import type { HarnessProtocolFact, RuntimeChannel } from '@ferretry/core-ferrets/contract';
import type { RuntimeCatalog, RuntimeView } from '../../../contract/index.ts';
import { type RepliesSource, repliesCatalog } from '../../../daemon/lib/service/replies-catalog.ts';
import { runtime } from '../app/features/fleet/account-support.ts';

const CODEX: HarnessProtocolFact = { kind: 'app-server', streams: true, typedRoute: true, evidence: 'measured' };

const catalog = (...runtimes: RuntimeView[]): RuntimeCatalog => ({ format: 'present', runtimes });

const source = (over: Partial<RepliesSource> = {}): RepliesSource => ({
  asked: () => undefined,
  protocol: harness => (harness === 'codex' ? CODEX : undefined),
  liveOn: () => true,
  ...over,
});

describe('repliesCatalog', () => {
  it('offers the choice for Codex, which streams and has a normal route, and one plain line for Claude Code', () => {
    const { runtimes } = repliesCatalog(
      catalog(runtime({ name: 'cx', harness: 'codex' }), runtime({ name: 'cl' })),
      source(),
    );
    expect(runtimes[0]?.channel).toEqual({
      asked: 'default',
      resolved: 'protocol',
      replies: { control: 'choice', protocol: 'app-server', defaultsTo: 'protocol', liveRepliesOn: true },
    });
    expect(runtimes[1]?.channel).toEqual({
      asked: 'default',
      resolved: 'typed',
      replies: {
        control: 'line',
        line: 'Claude Code shows live text from its screen; there is no protocol to switch.',
      },
    });
  });

  it('follows Live replies for the default and reads the file’s word for the runtime asked about', () => {
    const asked: string[] = [];
    const { runtimes } = repliesCatalog(
      catalog(runtime({ name: 'cx', harness: 'codex' }), runtime({ name: 'cx-typed', harness: 'codex' })),
      source({
        liveOn: () => false,
        asked: name => {
          asked.push(name);
          return name === 'cx-typed' ? ('typed' satisfies RuntimeChannel) : undefined;
        },
      }),
    );
    expect(asked).toEqual(['cx', 'cx-typed']);
    expect(runtimes[0]?.channel).toMatchObject({
      asked: 'default',
      resolved: 'typed',
      replies: { defaultsTo: 'typed', liveRepliesOn: false },
    });
    expect(runtimes[1]?.channel).toMatchObject({ asked: 'typed', resolved: 'typed' });
  });

  it('names a harness the way its view does, and keeps everything else in the list as it was', () => {
    const view = runtime({ name: 'kiro-work', harness: 'kiro' });
    const listed = repliesCatalog({ ...catalog(view), format: 'none' }, source());
    expect(listed.format).toBe('none');
    expect(listed.runtimes[0]).toMatchObject({ name: 'kiro-work', harness: 'kiro' });
    expect(listed.runtimes[0]?.channel?.replies).toEqual({
      control: 'line',
      line: 'kiro has no live route in Ferretry yet, so it runs normally.',
    });
  });

  it('uses the name the view carries for its harness', () => {
    const view = { ...runtime({ name: 'kiro-work', harness: 'kiro' }), harnessDisplayName: 'Kiro' };
    expect(repliesCatalog(catalog(view), source()).runtimes[0]?.channel?.replies).toEqual({
      control: 'line',
      line: 'Kiro has no live route in Ferretry yet, so it runs normally.',
    });
  });
});
