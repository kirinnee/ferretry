/**
 * `@ferretry/app/ui` — THE SHARED UI KIT plugin app halves draw with, so no plugin re-copies a primitive. Copied from
 * today's PWA: the primitives, sheet, menu, tabs, picker, command bar, the feature-free hooks and helpers, and the
 * Trusted Types policies (the shell owns them: a browser refuses a second policy of the same name). The stylesheet
 * (`design-system.css`) and Tailwind's utilities are loaded once by the shell; a plugin imports no CSS of this kit.
 */
export * from './primitives.tsx';
export * from './bottom-sheet.tsx';
export * from './brand-mark.tsx';
export type { FerretProps } from './ferret/ferret.tsx';
/** The mascot. Its drawing is a lazy chunk (`ferret/app-ferret.ts`), so it is not in the entry chunk. */
export { Ferret } from './ferret/app-ferret.ts';
export * from './empty-ferret.tsx';
export * from './cache-updating.tsx';
export * from './chunk-error-boundary.tsx';
export * from './command-bar.tsx';
export * from './confirm-to-see.tsx';
export * from './command-bar-model.ts';
export * from './context-menu.tsx';
export * from './page-group-list.tsx';
export * from './fast-switch.tsx';
export * from './segmented-choice.tsx';
export * from './form-parts.tsx';
export * from './secret-field.tsx';
export * from './fullscreen-toggle.tsx';
export * from './palette-ranking.ts';
export * from './palette-shortcut.ts';
export * from './panel-typography.tsx';
export * from './picker-combobox.tsx';
export * from './picker-model.ts';
export * from './pull-to-palette-region.tsx';
export * from './route-link.tsx';
export * from './setup-ui.tsx';
export * from './sheet-tabs.tsx';
export * from './loading.tsx';
export * from './spinner.tsx';
export * from './stale-mark.tsx';
export * from './theme-toggle.tsx';
export * from './underline-tabs.tsx';
export { PageTabs, type PageTabSpec, pagePanelId, pageTabId } from './page-tabs.tsx';
export * from './hooks/use-app-viewport.ts';
export * from './hooks/use-back-dismiss.ts';
export { scrollerOf } from './lib/scroller-of.ts';
export * from './hooks/use-dialog-focus.ts';
// Named, not `export *`: the lazy ferret shares these two hook files, and Bun (the visual scenes' builder, 1.4.4) then drops their set-up
// behind a star export, so React is undefined in every page that uses them.
export { useDocumentVisible, whenBackOnScreen } from './hooks/use-document-visible.ts';
export { ENTER_PAUSE_MS, useEnterPause } from './hooks/use-enter-pause.ts';
export * from './hooks/use-fine-pointer.ts';
export * from './hooks/use-fullscreen.ts';
export * from './hooks/use-input-modality.ts';
export * from './hooks/use-keyboard-open.ts';
export * from './hooks/use-layout-mode.ts';
export * from './hooks/use-live-clock.ts';
export * from './hooks/use-now.ts';
export * from './hooks/use-pull-to-palette.ts';
export * from './hooks/use-pull-to-search.ts';
export * from './hooks/use-scrim-dismiss.ts';
export * from './lib/class-names.ts';
export * from './lib/context-menu-policy.ts';
export * from './lib/context-menu-scroll.ts';
export * from './lib/escape-closes.ts';
export * from './lib/fullscreen.ts';
export * from './lib/keyboard-capture.ts';
export * from './lib/popover-placement.ts';
export * from './lib/orientation-lock.ts';
export * from './lib/title-marquee.ts';
export * from './lib/viewport-diagnostics.ts';
export * from '../security/trusted-types.ts';
export * from './copy-button.tsx';
export * from './external-link.tsx';
export * from './filter-chips.tsx';
export * from './context-list.tsx';
export * from './side-pane-search.tsx';
export * from './hooks/use-settled-busy.ts';
export * from './hooks/use-touch-affected.ts';
export * from './change-apply-panel.tsx';
export * from './change-authority.ts';
export * from './login-usage.tsx';
export * from './agent-row.tsx';
export * from './status-view.tsx';
export * from './metric-chart.tsx';
export * from './dialog.tsx';
export * from './model-select.tsx';
export * from './select-box.tsx';
export * from './model-tiers.ts';
export * from './live-model-list.ts';
export * from './local-models-note.tsx';
export { ImageViewer, type ImageViewerProps, type ViewerImage } from './image-viewer.tsx';
export * from './lib/reveal-hidden.ts';
export * from './jump-to-latest.tsx';
export * from './floating.tsx';
export { NUMBER_CARD_DELAY_MS, NumberCard } from './number-card.tsx';
export { type NumberFacts, type NumberKind, numberCardRows } from './lib/number-card-model.ts';
export { noteFerretName, type PageLineAbout, type PageLineWords, pageLines } from './page-line-store.ts';
export * from './sortable-list.tsx';
export { motionAllowed, useMotionAllowed } from './use-motion-allowed.ts'; // Named for the same reason as `use-document-visible`.
export * from './lib/sortable-order.ts';
export * from './living-background.tsx';
export * from './read-press.ts';
export * from './inline-code.tsx';
export * from './action-row.tsx';
export * from './action-button.tsx';
export * from './hooks/use-busy-action.ts';
export * from './owner-reveal.tsx';
export * from './data-view.tsx';
export * from './donut-chart.tsx';
export * from './link-graph.tsx';
export * from './radar-chart.tsx';
export * from './viz-tone.ts';
export * from './timeline-chart.tsx';
export * from './fold.tsx';
export * from './fold-model.ts';
export { forgetFoldStores } from './fold-store.ts';
export { useButtonSettle } from '../compose/use-press-settle.ts';
export { HELD_DECIDE_WORDS, HeldDecideLine } from './held-decide-line.tsx';
export { WaitsForYourOk } from './waits-for-your-ok.tsx';
export { ReadToEnd } from './read-to-end.tsx';
export { type OpenedWindow, SignInLine, type SignInLineProps, type WindowOpener } from './sign-in-line.tsx';
export {
  lateWords,
  type OneCode,
  SignInCode,
  type SignInCodeProps,
  takenWords,
  useOneCode,
} from './one-code.tsx';
export { SENT_VALUE_LATE_MS, SentValue, type SentValueProps } from './sent-value.tsx';
export type { PasteKind } from './paste-judge.ts';
export * from './install-rows.tsx';
export * from './install-rows-model.ts';
export { InTitleBar } from './in-title-bar.tsx';
export { ItemNumber, type ItemNumberFacts, type ItemNumberKind } from './item-number.tsx';
export { SegmentCard, type SegmentCardProps } from './segment-card.tsx';
export {
  SEGMENTS,
  TOPIC_SEGMENTS,
  type SegmentId,
  type SegmentSpec,
  SegmentSign,
  segmentById,
  segmentOfPart,
} from './segments.tsx';
export * from '../diff/index.ts';
