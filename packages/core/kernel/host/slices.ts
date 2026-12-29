/**
 * `SpawnOptions.slice`: a child that lives below the ferrets' fence (docs/ferret-limits.md § Voice), one rule for the real host and the
 * testing host.
 *
 * The plugin never holds systemd's words. Terminals owns the limits, prepares the slice and says its unit; the plugin hands that unit to
 * `start`, and the kernel puts the child in it. What a plugin may name is bounded by its manifest (`permissions.slices`): only a slice
 * below the ferrets' one, only by its own last word, never a ferret's.
 */
import type { SpawnOptions, SpawnPort } from '../contract/ports.ts';
import { programName } from '../manifest/reach.ts';
import { PermissionError } from './permissions.ts';

/** `<product>_fleet-<word>.slice`: the one shape Terminals gives a slice of its own below the ferrets' one. */
const BELOW_THE_FLEET = /^[A-Za-z0-9_]+_fleet-([a-z]+)\.slice$/u;

/** Why this start may not go in that slice, or `undefined` when it may. */
export function sliceRefusal(
  plugin: string,
  declared: readonly string[] | undefined,
  program: string,
  options: SpawnOptions & { readonly slice: string },
): string | undefined {
  const word = BELOW_THE_FLEET.exec(options.slice)?.[1];
  if (word === undefined || !(declared ?? []).includes(word))
    return `${plugin} may not start ${programName(program)} in ${options.slice}: its manifest does not declare that slice.`;
  if (options.forFerret !== undefined || options.detached !== undefined)
    return `${plugin} may not start ${programName(program)} in a slice of its own and for a ferret, or detached, at once.`;
  return undefined;
}

/** The words that put a child in `slice`. The scope execs it in place, so the child keeps its pid and its pipes. */
export function inSlice(slice: string, program: string, args: readonly string[]): readonly [string, ...string[]] {
  return [
    'systemd-run',
    '--user',
    '--scope',
    '--quiet',
    '--collect',
    `--slice=${slice}`,
    '--',
    program,
    ...args,
  ];
}

const asked = (options: SpawnOptions | undefined): options is SpawnOptions & { readonly slice: string } =>
  options?.slice !== undefined;

/** A plugin's spawn port with the slice rule around it. A call without a slice goes on unchanged. */
export function allowSlices(plugin: string, declared: readonly string[] | undefined, port: SpawnPort): SpawnPort {
  const refuse = (sentence: string): never => {
    throw new PermissionError(sentence);
  };
  const onlyStart = (program: string, options: SpawnOptions | undefined): void => {
    if (asked(options)) refuse(`${plugin} may start ${programName(program)} in a slice only with start.`);
  };
  return {
    run: async (program, args, options) => {
      onlyStart(program, options);
      return await port.run(program, args, options);
    },
    runBytes: async (program, args, options) => {
      onlyStart(program, options);
      return await port.runBytes(program, args, options);
    },
    start: (program, args, options) => {
      if (asked(options)) {
        const why = sliceRefusal(plugin, declared, program, options);
        if (why !== undefined) refuse(why);
      }
      return port.start(program, args, options);
    },
  };
}
