/** One loop's page: where a `~L4` in a text leads, as a tab beside the chat, or by address where there is no chat. The panel's own tab lists the loops. */
import { manifestFragment, panel, screen } from '@ferretry/kernel/manifest';

export default manifestFragment({
  ui: { screens: [screen('loop', { path: 'loop/:loop' })], panels: [panel('ferret.side', { id: 'loops', order: 22 })] },
});
