import { TERMINAL_NAME_ENV } from '@ferretry/core-ferrets/contract';
import { implementCli } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { DiskPackageFolder } from './adapters/disk-package-folder.ts';
import { buildToolVerbs } from './lib/commands.ts';

/** Tools (cli half): `fy tool add|ls|show|search|rm|use|run`. A package folder is read here, on the machine the person types at, and sent to the daemon whole. */
export default implementCli(manifest, {
  build: ({ client, io, env }) => ({
    verbs: buildToolVerbs(client, io, new DiskPackageFolder(), () => env?.['PWD'], env?.[TERMINAL_NAME_ENV]),
  }),
});
