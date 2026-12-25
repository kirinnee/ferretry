import { implementCli } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';

/** Topics' CLI half: no verb of its own yet (`fy topic …` is still declared and run by Asks; it moves in the next piece). */
export default implementCli(manifest, { build: () => ({}) });
