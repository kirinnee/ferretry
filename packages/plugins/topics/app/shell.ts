/** THE ONE SEAM to the app shell: every file of this half takes what the shell owns (its UI kit, the router, the prose kit, slot mounts) from here. */
export { Button, PageTabs, pagePanelId, pageTabId } from '@ferretry/app/ui';
export {
  ChangesSince,
  changeReads,
  daemonHomeHref,
  daemonOfClient,
  PanelSlot,
  ReferenceSurfaceProvider,
  useReferenceProofs,
  useReferenceSurface,
  showTopicHere,
  TopicMark,
  topicAddress,
  useLiveRead,
  useOverlayOwnChat,
  usePluginOff,
  useRouter,
  useScreenHref,
  useSlotHasUsablePanels,
  useWorkspaceInstances,
  WorkProse,
} from '@ferretry/app';
