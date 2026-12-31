/** THE BAR BELOW THE HEAD at 1280. The rows are `support/browser/float-head-rows.ts`. */
import { floatHeadRows } from '../support/browser/float-head-rows.ts';

floatHeadRows([
  {
    "name": "chat-wide",
    "width": 1280,
    "height": 800,
    "path": "/d/ws/ferrets/zoe/chat?asks=1&theme=studio-light",
    "controls": [
      "[data-side-tab-row] [role=\"tab\"]"
    ],
    "oneLine": false
  },
  {
    "name": "item-wide",
    "width": 1280,
    "height": 800,
    "path": "/d/ws/agenda/zoe/A1?asks=1&cards=cards-design&theme=studio-light",
    "controls": [
      ".fy-ask-head [data-ask-close]",
      ".fy-ask-head [data-ask-more]",
      ".fy-item .kt-page-tab"
    ],
    "oneLine": false
  }
]);
