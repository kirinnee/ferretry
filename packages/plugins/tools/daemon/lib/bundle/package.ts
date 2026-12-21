import { createHash } from 'node:crypto';
import { canonicalJson } from '@ferretry/std';
import type { RegistryPartPreview } from '@ferretry/plugin-registry/contract';
import { refusedLine } from '@ferretry/core-vault/contract';
import { z } from 'zod';
import { isScriptFile, portableSourceRefusal, tellsToRun, tellsToRunWords } from '@ferretry/plugin-registry/contract';
import { InstallNameSchema, SkillFileSchema, ToolPackageSchema, skillRefusal } from '../../../contract/index.ts';

/** The wire format carries recipes and instructions, and secret slot NAMES only. */
export const ToolBundleSchema = z
  .strictObject({
    tools: z
      .array(
        z.strictObject({
          manifest: ToolPackageSchema,
          skill: z.array(SkillFileSchema),
          as: InstallNameSchema,
        }),
      )
      .min(1)
      .max(32),
  })
  .superRefine((bundle, context) => {
    const names = new Set<string>();
    const bins = new Set<string>();
    const slots = new Set<string>();
    for (const [index, tool] of bundle.tools.entries()) {
      const bin = tool.manifest.bin ?? tool.manifest.name;
      const why = skillRefusal(tool.skill);
      if (why !== undefined) context.addIssue({ code: 'custom', path: ['tools', index, 'skill'], message: why });
      if (names.has(tool.manifest.name) || bins.has(bin))
        context.addIssue({
          code: 'custom',
          path: ['tools', index],
          message: 'bundle tool names and program names must be unique',
        });
      names.add(tool.manifest.name);
      bins.add(bin);
      for (const secret of tool.manifest.secrets) slots.add(secret.name);
    }
    if (slots.size > 64) context.addIssue({ code: 'custom', message: 'a bundle asks for at most 64 secret names' });
    const portableRefusal = portableSourceRefusal(bundle, refusedLine);
    if (portableRefusal !== undefined) context.addIssue({ code: 'custom', message: portableRefusal });
  });
export type ToolBundle = z.infer<typeof ToolBundleSchema>;

/** Stable, bounded witnesses; no clocks, handles or credentials participate. */
export function bundleFingerprint(value: unknown): string {
  const encoded = canonicalJson(value);
  if (!encoded.ok) throw new Error('The tool bundle is not canonical JSON');
  return createHash('sha256').update(encoded.text).digest('hex');
}

export const bundlePlaceholders = (bundle: ToolBundle): string[] =>
  [...new Set(bundle.tools.flatMap(tool => tool.manifest.secrets.map(secret => secret.name)))].toSorted();

/** Every carried file in full, including the manifest with its exact flake reference AND content pin. */
export const bundleReview = (bundle: ToolBundle): RegistryPartPreview['review'] =>
  bundle.tools.flatMap(tool => [
    {
      label: `${tool.manifest.name}/tool.yaml (manifest)`,
      text: JSON.stringify(tool.manifest, null, 2),
      document: true,
    },
    { label: `${tool.manifest.name}: project install`, text: tool.as, document: false },
    ...tool.skill
      .toSorted((a, b) => a.path.localeCompare(b.path))
      .map(file => ({
        label: `${tool.manifest.name}/${tool.manifest.skill}/${file.path}`,
        text: file.content,
        document: true,
      })),
  ]);

/**
 * The carried skills are given to ferrets at launch, so a bundle gets the same "tells a ferret to run things" scan a
 * standalone skill gets: one warning naming every file, by tool, whose text asks for commands or the web.
 */
export function bundleWarnings(bundle: ToolBundle): RegistryPartPreview['warnings'] {
  const found = bundle.tools.map(tool =>
    tellsToRun(
      tool.skill.map(file => ({ path: `${tool.manifest.name}/${file.path}`, content: file.content })),
      isScriptFile,
    ),
  );
  const words = tellsToRunWords({ runs: found.flatMap(entry => entry.runs), web: found.flatMap(entry => entry.web) });
  return words === undefined ? [] : [{ code: 'tells-to-run', text: words }];
}
