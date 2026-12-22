import { hasLocalFolder, type FerretsApi } from '@ferretry/core-ferrets/contract';
import type { FencedPath } from '@ferretry/kernel/contract';
import { credentialDigest } from '../lib/wrapper/digest.ts';
import type { WrapperLaunch } from '../lib/wrapper/launch.ts';

/** Current settings alone cannot prove a launch. Bracket its durable receipt with the runner handle, refusing a changed read. */
export async function runningWrapperLaunches(
  ferrets: Pick<FerretsApi, 'list' | 'handle' | 'launchRecord'>,
): Promise<readonly WrapperLaunch[]> {
  return await Promise.all(
    (await ferrets.list())
      .filter(ferret => ferret.state !== 'stopped')
      .map(async ferret => {
        const id = String(ferret.id);
        if (!hasLocalFolder(ferret) || ferret.movedTo !== undefined) return { id };
        const subject = {
          ferret: ferret.id,
          harness: ferret.harness,
          folder: ferret.folder as FencedPath,
          ...(ferret.runtime === undefined ? {} : { runtime: ferret.runtime }),
        };
        const before = await ferrets.handle(ferret.id).catch(() => undefined);
        const record = await ferrets.launchRecord?.(ferret.id).catch(() => undefined);
        const after = await ferrets.handle(ferret.id).catch(() => undefined);
        if (before === undefined || before !== after || record === undefined) return { id, subject };
        return {
          id,
          subject,
          launchedAt: Date.parse(record.at),
          launchId: credentialDigest(JSON.stringify([before, record.at])),
        };
      }),
  );
}
