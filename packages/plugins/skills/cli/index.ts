import { skeletonCli } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';

/**
 * Skeleton cli half (§10.3): listed in ports-pending.json until the port lands. Skills themselves work (a profile hands
 * them to every ferret on it), so the commands say where, and never that skills are missing.
 */
export default skeletonCli(
  manifest,
  'The `skill` commands are not built yet, but skills work: in the app, Settings › Skills lists them, and Settings › Profiles is where a profile gets them for its ferrets.',
);
