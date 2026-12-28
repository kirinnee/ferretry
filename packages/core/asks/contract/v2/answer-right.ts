import { cap } from '@ferretry/core-gate/contract';

/**
 * THE RIGHT TO ANSWER: what every door asks that answers, decides or writes on the agenda or on a topic (docs/grants.md). A device that only
 * reads and chats is refused by the grant alone; nobody else is asked more (`grantOnly`). One owner, for the plugins that declare such a door.
 */
export const ANSWER_RIGHT = /* @__PURE__ */ cap('fleet', 'configure', { grantOnly: true });
