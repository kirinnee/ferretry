/**
 * OPENING A PULL REQUEST, A CI RUN OR AN ISSUE from anywhere in the app: as a tab beside the chat on screen, and where there is none (a
 * phone, a page that is no chat) as its whole page. One way for a link, a reference and a row.
 */
import { type OwnPage, showPullHere } from '@ferretry/app';
import { createElement } from 'react';
import { hasControls } from '../features/diff/visible-text.tsx';
import { askThing } from '../features/project-side/open-things.ts';
import { LinkLabel } from './link-label.tsx';
import type { LinkNamesStore } from './link-names.ts';
import { type Thing, thingName, thingPath } from './thing.ts';

/** The page of one thing: its name, its whole page's address, and how to show it beside the chat on screen (`false`: it cannot be). */
export function pageOfThing(daemon: string, thing: Thing, names?: LinkNamesStore): OwnPage {
  const title = names?.of(thing)?.title;
  return {
    name: thingName(thing),
    // A tooltip cannot show a hidden control character as a sign, as the label does: such a title is left out of it.
    ...(title === undefined || title === '' || hasControls(title) ? {} : { title }),
    to: thingPath(daemon, thing, true),
    here: () => showPullHere({ daemon, target: askThing(thing) }),
    ...(names === undefined || title === undefined || title === ''
      ? {}
      : { label: () => createElement(LinkLabel, { store: names, thing, title }) }),
  };
}
