import type { PreviewWay } from '@ferretry/plugin-updates/contract';
import type { PreviewJob } from './preview.ts';

/** The update of a Nix profile entry that follows the preview's branch: `nix-update.sh update <entry>`. */
export function nixPreview(way: Extract<PreviewWay, { kind: 'nix' }>, stamp: number): PreviewJob {
  return {
    script: 'nix-update.sh',
    args: ['update', way.entry],
    bin: way.bin,
    variables: { FY_UPDATE_STAMP: String(stamp) },
  };
}
