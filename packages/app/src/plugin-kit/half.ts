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
    };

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
    };
  } catch (error) {
    return { kind: 'failed', reason: error instanceof Error ? error.message : String(error) };
  }
}
