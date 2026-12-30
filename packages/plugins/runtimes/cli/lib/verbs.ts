import type { VerbInvocation } from '@ferretry/kernel/manifest';
import type { AccountCommandDeps } from './fleet/account-ports.ts';
import { modelSetAdd, modelSetEdit, modelSetLs, modelSetRm, modelSetShow } from './model-set/commands.ts';
import { profileBuild, profileEdit, profileLs, profileRm, profileShow } from './profile/commands.ts';
import {
  runtimeAdd,
  runtimeDisable,
  runtimeEnable,
  runtimeLs,
  runtimeRename,
  runtimeRm,
  runtimeSet,
  runtimeSettle,
  runtimeShow,
} from './runtime/commands.ts';
import { runtimeLink, runtimeScan } from './setup/commands.ts';

/** One verb: it prints through `deps.out`, sets the exit code there and refuses by throwing an `AccountCommandError`. */
export type VerbBody = (deps: AccountCommandDeps, invocation: VerbInvocation) => Promise<void>;

/** Every verb the manifest declares, by its exact verb line. A verb the manifest adds is a type error here. */
export const VERB_BODIES = {
  runtimes: runtimeLs,
  'runtime ls': runtimeLs,
  'runtime add': runtimeAdd,
  'runtime settle': runtimeSettle,
  'runtime show': runtimeShow,
  'runtime set': runtimeSet,
  'runtime disable': runtimeDisable,
  'runtime enable': runtimeEnable,
  'runtime rename': runtimeRename,
  'runtime rm': runtimeRm,
  'runtime link': runtimeLink,
  'runtime scan': runtimeScan,
  profiles: profileLs,
  'profile ls': profileLs,
  'profile show': profileShow,
  'profile build': profileBuild,
  'profile edit': profileEdit,
  'profile rm': profileRm,
  'model-set ls': modelSetLs,
  'model-set show': modelSetShow,
  'model-set add': modelSetAdd,
  'model-set edit': modelSetEdit,
  'model-set rm': modelSetRm,
} as const satisfies Record<string, VerbBody>;
