import type {
  AppImplementation,
  Manifest,
  PanelProps,
  PluginClient,
  RendererProps,
  ScreenProps,
  SettingsProps,
} from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';

/**
 * What a half supplies for the P3 hooks, by the local id its manifest declared. Data only: a post-processor returns display
 * spans for a text it is given, a menu entry is told its subject when chosen. Nothing here draws.
 */
export interface HalfHooks {
  readonly contextMenus?: Readonly<Record<string, (subject: string | undefined) => unknown>>;
  readonly postProcessing?: Readonly<Record<string, (text: string) => unknown>>;
  /** The views a half draws as overlays, by the local id its manifest declared. */
  readonly overlays?: Readonly<Record<string, View<Record<string, never>>>>;
}

/** The single framework narrowing, used for app-held halves and frame-held halves alike. */
export type View<Props> = (props: Props) => ReactNode;
export type BuiltHalf =
  | { readonly kind: 'skeleton' }
  | { readonly kind: 'failed'; readonly reason: string }
  | {
      readonly kind: 'built';
      readonly screens: Readonly<Record<string, View<ScreenProps>>>;
      readonly panels: Readonly<Record<string, View<PanelProps>>>;
      readonly settings: Readonly<Record<string, View<SettingsProps>>>;
      readonly renderers: Readonly<Record<string, View<RendererProps>>>;
      readonly hooks?: HalfHooks;
    };

/** Only the functions a half gave, under the two hook names the app asks for; anything else is dropped. */
function hooksOf(value: unknown): { readonly hooks?: HalfHooks } {
  return typeof value === 'object' && value !== null ? { hooks: narrowHooks(value) } : {};
}

function narrowHooks(value: object): HalfHooks {
  const record = (section: unknown): Record<string, (...args: never[]) => unknown> => {
    if (typeof section !== 'object' || section === null) return {};
    return Object.fromEntries(
      Object.entries(section).filter(
        (entry): entry is [string, (...args: never[]) => unknown] => typeof entry[1] === 'function',
      ),
    );
  };
  const given = value as Record<string, unknown>;
  return {
    contextMenus: record(given.contextMenus) as NonNullable<HalfHooks['contextMenus']>,
    postProcessing: record(given.postProcessing) as NonNullable<HalfHooks['postProcessing']>,
    overlays: record(given.overlays) as NonNullable<HalfHooks['overlays']>,
  };
}

const NONE: BuiltHalf = Object.freeze({ kind: 'skeleton' });

/** Build once over the client this host supplies. A broken half cannot take down the host or another half. */
export function buildClientHalf<M extends Manifest>(
  half: AppImplementation<M> | undefined,
  manifest: M,
  client: PluginClient,
): BuiltHalf {
  if (half === undefined || half.skeleton === true || half.build === undefined) return NONE;
  try {
    const built = half.build({ manifest, client });
    const narrow = <P>(section: unknown): Readonly<Record<string, View<P>>> =>
      (section ?? {}) as Readonly<Record<string, View<P>>>;
    return {
      kind: 'built',
      screens: narrow<ScreenProps>(built.screens),
      panels: narrow<PanelProps>(built.panels),
      settings: narrow<SettingsProps>(built.settings),
      renderers: narrow<RendererProps>(built.renderers),
      ...hooksOf((built as { readonly hooks?: unknown }).hooks),
    };
  } catch (error) {
    return { kind: 'failed', reason: error instanceof Error ? error.message : String(error) };
  }
}
