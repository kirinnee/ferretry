/** What Loops adds to a task a loop has taken (its tag, its part of the page, a line for a ferret that starts on it): the general places. */
import { Places } from '@ferretry/core-asks/contract';
import { manifestFragment } from '@ferretry/kernel/manifest';

export default manifestFragment({ hooks: { takes: [{ hook: Places }] } });
