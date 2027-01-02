/** THE BAR BELOW THE HEAD at 390. The rows are `support/browser/float-head-rows.ts`. */
import { floatHeadRows } from '../support/browser/float-head-rows.ts';

floatHeadRows([
  {
    name: 'chat',
    width: 390,
    height: 844,
    path: '/d/ws/ferrets/zoe/chat?asks=1&theme=studio-light',
    controls: ['.fy-chat-menu', '[data-side-tab-row] [role="tab"]'],
    oneLine: true,
  },
  {
    name: 'item',
    width: 390,
    height: 844,
    path: '/d/ws/agenda/zoe/A1?asks=1&cards=cards-design&theme=studio-light',
    controls: ['.fy-ask-head [data-ask-close]', '.fy-ask-head [data-ask-more]', '.fy-item .kt-page-tab'],
    oneLine: true,
    pullsOut: '.fy-ask-head',
  },
  {
    // The Inbox has its own line (Menu, filters, search, X): the bar hangs below it.
    name: 'inbox',
    width: 390,
    height: 844,
    path: '/d/ws/agenda?asks=1&theme=studio-light',
    controls: ['.fy-inbox-head [data-overlay-menu]', '.fy-inbox-head [data-overlay-close]'],
    oneLine: true,
    pullsOut: '.fy-inbox-head',
  },
]);
