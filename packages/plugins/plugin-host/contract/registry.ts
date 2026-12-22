import { z } from 'zod';
import { PluginHostIdSchema } from './wire.ts';

/** The portable source, never a built executable or a local setting. The host parses the manifest as data. */
export const PluginPackageSchema = z.strictObject({
  id: PluginHostIdSchema,
  files: z
    .array(
      z.discriminatedUnion('encoding', [
        z.strictObject({
          path: z.string().min(1).max(500),
          encoding: z.literal('text'),
          content: z.string().max(1024 * 1024),
          size: z
            .number()
            .int()
            .nonnegative()
            .max(1024 * 1024),
        }),
        z.strictObject({
          path: z.string().min(1).max(500),
          encoding: z.literal('base64'),
          content: z.string().max(1_398_104),
          size: z
            .number()
            .int()
            .nonnegative()
            .max(1024 * 1024),
        }),
      ]),
    )
    .min(1)
    .max(200),
});
export type PluginPackage = z.infer<typeof PluginPackageSchema>;
