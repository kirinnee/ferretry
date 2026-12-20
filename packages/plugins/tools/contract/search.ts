/**
 * Tool search (REG TL-1): the Nix channel's package list, read once per pin, searched on the machine. Never `nix search` (a cold
 * one took 51 s and 5.3 GB); any other flake is added by its address, not searched. Pure: no IO.
 */
import { z } from 'zod';

export const SEARCH_LIMIT_MAX = 50;
export const SEARCH_LIMIT_DEFAULT = 20;
/** A flake a ferret or a person can act on is a package name; the rest of the entry is what they read before choosing. */
export const PackageEntrySchema = z.strictObject({
  /** The attribute in nixpkgs: `jq`, `python3Packages.requests`. What `nixpkgs#<attr>` names. */
  attr: z.string().min(1).max(200),
  version: z.string().max(100).optional(),
  description: z.string().max(500).optional(),
  /** SPDX id or full name, joined with `, ` when several; `undefined` when the list names none. */
  license: z.string().max(200).optional(),
  homepage: z.string().max(500).optional(),
  /** The Nix systems it builds on (`x86_64-linux`); empty or absent when the list names none. */
  // The live channel already lists 45 platforms for ordinary packages such as jq.
  platforms: z.array(z.string().max(40)).max(256).optional(),
});
export type PackageEntry = z.infer<typeof PackageEntrySchema>;

export const ToolSearchQuerySchema = z.strictObject({
  q: z.string().trim().min(1).max(100),
  limit: z.number().int().min(1).max(SEARCH_LIMIT_MAX).optional(),
  /** Only what builds on this Nix system (`aarch64-darwin`), else every entry. */
  system: z
    .string()
    .regex(/^[a-z0-9_]+-[a-z]+$/u)
    .max(40)
    .optional(),
});
export type ToolSearchQuery = z.infer<typeof ToolSearchQuerySchema>;

export const ToolSearchAnswerSchema = z.union([
  z.strictObject({
    /** The channel revision the list stands for. */
    pin: z.string().min(1),
    /** How many entries matched in all (`results` holds the best `limit`). */
    total: z.number().int().nonnegative(),
    results: z.array(PackageEntrySchema),
    /** `fetched`: this call read the list from the channel; `stored`: from this machine's copy. */
    from: z.enum(['fetched', 'stored']),
  }),
  /** The search could not be answered, with the reason in one sentence (offline and nothing stored, a malformed list). */
  z.strictObject({ unavailable: z.string().min(1) }),
]);
export type ToolSearchAnswer = z.infer<typeof ToolSearchAnswerSchema>;

/** The channel points to one immutable release on the explicitly permitted release host. */
export const CHANNEL_HOST = 'channels.nixos.org';
export const CHANNEL_RELEASE_HOST = 'releases.nixos.org';
