import {
  FerretLaunchEnvironmentFiles,
  FerretLaunchRecordFiles,
  type FerretId,
  FerretRulesReadFiles,
  LaunchParts,
} from '../../contract/index.ts';
import { ChangedRules, type RuleWords } from '../lib/ferrets/changed-rules.ts';
import { applicableInstructions } from '../lib/ferrets/launch-sections.ts';
import type { FerretsFeature } from './types.ts';

/** Ferretry's own rules that were reworded since a ferret read them: what it is told, and the words (`fy instructions --text changed`). */
export default {
  id: 'changed-rules',
  register: f => {
    const { kernel, hooks, registry } = f;
    const rules = new ChangedRules({
      launched: async ferret => {
        const read = await kernel.state.read(FerretLaunchRecordFiles, ferret);
        return read.ok ? read.value : undefined;
      },
      read: async ferret => {
        const read = await kernel.state.read(FerretRulesReadFiles, ferret);
        return read.ok ? read.value : undefined;
      },
      write: async (ferret, before, next) => {
        // Another launch wrote its own meanwhile: that one stays (the same value back writes nothing).
        await kernel.state.update(
          FerretRulesReadFiles,
          current => (current === undefined || current.at === before?.at ? next : current),
          ferret,
        );
      },
      words: async ferret => {
        const record = registry.get(ferret);
        if (record === undefined) return [];
        const launched = await kernel.state.read(FerretLaunchEnvironmentFiles, ferret);
        const said: RuleWords[] = applicableInstructions(kernel.snapshot.current().instructions, record).map(
          ({ id, text }) => ({ name: id, text }),
        );
        for (const { item } of hooks.contributions(LaunchParts))
          for (const { id, text } of (await item.rulesNow?.({
            role: record.role,
            ...(record.parent === undefined ? {} : { parent: record.parent }),
            ...(record.mode === undefined ? {} : { mode: record.mode }),
            switches: launched.ok ? (launched.value ?? {}) : {},
          })) ?? [])
            said.push({ name: id, text });
        return said;
      },
    });
    f.late.changedRules = rules;
    return { port: { tellChangedRules: async (ferret: FerretId, leave) => await rules.tell(ferret, leave) } };
  },
} satisfies FerretsFeature;
