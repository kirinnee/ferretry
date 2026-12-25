/**
 * PROJECT AND MACHINE LOOP SETTINGS (PLAN §14b): `config/loop-projects/<project>.yaml` and `config/loops.yaml`. Reading is for
 * anyone who may see loops; WRITING is the owner's alone (a ferret changes loops it made, never the limits that bind every loop
 * of a project). The write still goes through the kernel's config writer, so a raise at any level is HELD until the owner
 * confirms it and a lower applies at once.
 */
import { ApiError, type ConfigPort } from '@ferretry/kernel/contract';
import {
  DEFAULT_MACHINE_LOOP_CEILING,
  DEFAULT_PROJECT_LOOP_SETTINGS,
  LOOP_CEILING_CONFIG,
  LOOP_PROJECT_NAME_PATTERN,
  LOOP_PROJECTS_CONFIG,
  type LoopSettingsAnswer,
  type LoopSettingsPatch,
} from '../../contract/index.ts';
import type { Authority } from './authority.ts';
import type { LoopCaller } from './caller.ts';

type Settings = Pick<ConfigPort, 'file' | 'collection' | 'etag' | 'fileState' | 'writeAsOwner'>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `run.minutes` set to 15 on a settings document: the top-level key's new value (a section keeps its other keys). */
const applyDotted = (
  current: Record<string, unknown>,
  key: string,
  value: number | undefined,
): Record<string, unknown> => {
  const [head, ...rest] = key.split('.');
  if (head === undefined || head === '') throw new ApiError(400, `"${key}" is not a setting`, 'invalid');
  if (rest.length === 0) return { ...current, [head]: value };
  const section = current[head];
  if (!isRecord(section) || rest.length > 1)
    throw new ApiError(400, `"${key}" is not a setting (only run.* and perLoop.* have sections)`, 'invalid');
  return { ...current, [head]: { ...section, [rest[0] as string]: value } };
};

export class LoopSettings {
  constructor(
    private readonly config: Settings,
    private readonly authority: Authority,
  ) {}

  /** What binds `scope` now: its file in effect over the defaults. */
  read(scope: string): LoopSettingsAnswer {
    if (scope === 'machine') {
      return {
        scope,
        file: this.config.fileState(LOOP_CEILING_CONFIG).state,
        settings: { ...(this.config.file(LOOP_CEILING_CONFIG) ?? DEFAULT_MACHINE_LOOP_CEILING) },
        defaults: { ...DEFAULT_MACHINE_LOOP_CEILING },
        sentences: [],
      };
    }
    if (!LOOP_PROJECT_NAME_PATTERN.test(scope))
      throw new ApiError(400, `"${scope}" is not a project id (or "machine")`, 'invalid');
    return {
      scope,
      file: this.config.fileState(LOOP_PROJECTS_CONFIG, scope).state,
      settings: { ...(this.config.collection(LOOP_PROJECTS_CONFIG).get(scope) ?? DEFAULT_PROJECT_LOOP_SETTINGS) },
      defaults: { ...DEFAULT_PROJECT_LOOP_SETTINGS },
      sentences: [],
    };
  }

  async write(caller: LoopCaller, scope: string, patch: LoopSettingsPatch): Promise<LoopSettingsAnswer> {
    const verdict = await this.authority.may(caller, 'settings');
    if (!verdict.allowed) throw new ApiError(403, verdict.reason, 'forbidden');
    const before = this.read(scope);
    let next: Record<string, unknown> = { ...before.settings };
    for (const [key, value] of Object.entries(patch.set)) next = applyDotted(next, key, value);
    for (const key of patch.unset) next = applyDotted(next, key, undefined);
    const machine = scope === 'machine';
    const def = machine ? LOOP_CEILING_CONFIG : LOOP_PROJECTS_CONFIG;
    const name = machine ? undefined : scope;
    const ifMatch = await this.config.etag(def, name);
    // Only the top-level keys that changed are written, so what the file does not say stays what it was.
    const changed = Object.fromEntries(
      Object.entries(next).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(before.settings[key])),
    );
    // The person's own save: one that loosens asks for the passkey before it writes. A ferret's is held, as before.
    const outcome = await this.config.writeAsOwner(def, name, { patch: changed }, { ifMatch });
    if (outcome.kind === 'conflict')
      throw new ApiError(409, 'the settings file changed since it was read; nothing was saved', 'conflict');
    if (outcome.kind === 'refused') {
      const problems = outcome.issues.map(issue => `${issue.path} ${issue.message}`.trim()).slice(0, 5);
      throw new ApiError(
        400,
        `the settings were not changed${problems.length === 0 ? '' : `: ${problems.join('; ')}`}`,
        'invalid',
      );
    }
    const after = this.read(scope);
    return outcome.kind === 'held'
      ? { ...after, outcome: 'held', sentences: [...outcome.sentences] }
      : { ...after, outcome: 'applied', sentences: [...outcome.loosened] };
  }
}
