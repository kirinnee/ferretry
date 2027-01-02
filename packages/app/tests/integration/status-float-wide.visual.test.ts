/** THE BAR BELOW THE HEAD at 1280, and over a short item on a phone. The rows are `support/browser/float-head-rows.ts`. */
import { floatHeadRows } from '../support/browser/float-head-rows.ts';

floatHeadRows([
  {
    name: 'chat-wide',
    width: 1280,
    height: 800,
    path: '/d/ws/ferrets/zoe/chat?asks=1&theme=studio-light',
    controls: ['[data-modes-trigger]'],
    oneLine: false,
  },
  {
    name: 'item-wide',
    width: 1280,
    height: 800,
    path: '/d/ws/agenda/zoe/A1?asks=1&cards=cards-design&theme=studio-light',
    controls: ['.fy-ask-head [data-ask-close]', '.fy-ask-head [data-ask-more]', '.fy-item .kt-page-tab'],
    oneLine: false,
    pullsOut: '.fy-ask-head',
  },
  {
    // A short item: its words end far above the foot, and a pull in the empty space brings out what lies under the bar too.
    name: 'item-short',
    width: 390,
    height: 844,
    path: '/d/ws/agenda/zoe/A1?asks=1&cards=cards-news&theme=studio-light',
    controls: ['.fy-ask-head [data-ask-close]', '.fy-ask-head [data-ask-more]'],
    oneLine: true,
    pullsOut: '.fy-ask-head',
  },
]);
