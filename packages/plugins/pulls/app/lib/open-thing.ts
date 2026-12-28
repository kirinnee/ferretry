/**
 * OPENING A PULL REQUEST, A CI RUN OR AN ISSUE from anywhere in the app: as a tab beside the chat on screen, and where there is none (a
 * phone, a page that is no chat) as its whole page. One way for a link, a reference and a row.
 */
import { type OwnPage, showPullHere } from '@ferretry/app';
import { askThing } from '../features/project-side/open-things.ts';
import { type Thing, thingName, thingPath } from './thing.ts';

/** The page of one thing: its name, its whole page's address, and how to show it beside the chat on screen (`false`: it cannot be). */
export const pageOfThing = (daemon: string, thing: Thing): OwnPage => ({
  name: thingName(thing),
  to: thingPath(daemon, thing, true),
  here: () => showPullHere({ daemon, target: askThing(thing) }),
});
