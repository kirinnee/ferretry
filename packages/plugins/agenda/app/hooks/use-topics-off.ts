/**
 * TOPICS SWITCHED OFF ON A MACHINE: the Agenda then offers no Topics place, no topic chip or filter and no words about them, and says ONE
 * sentence where an old link or an item's page still leads to a topic. The topics themselves stay stored and are back when the plugin is on.
 */
import { usePluginOff } from '../shell.ts';

export const useTopicsOff = (daemon: string): boolean => usePluginOff(daemon, 'topics');

/** Said in place of a topic that a link still names. */
export const TOPICS_OFF_LINE =
  'Topics are switched off on this machine, so this topic can’t be shown. It is back when they are switched on again.';

/** Said in place of a topic's page inside an item. */
export const TOPICS_OFF_PAGE_LINE =
  'This page belongs to a topic, and topics are switched off on this machine. It is back when they are switched on again.';
