/**
 * THE LANGUAGES A CHAT RARELY SHOWS, fetched when the first code block of one is drawn (`highlight.ts` says how). Together they are
 * about 20 KB gzip that every first load paid for. Only `highlight.ts` imports this file, and only with `import()`.
 */

import csharp from 'highlight.js/lib/languages/csharp';
import kotlin from 'highlight.js/lib/languages/kotlin';
import lua from 'highlight.js/lib/languages/lua';
import perl from 'highlight.js/lib/languages/perl';
import php from 'highlight.js/lib/languages/php';
import r from 'highlight.js/lib/languages/r';
import ruby from 'highlight.js/lib/languages/ruby';
import scala from 'highlight.js/lib/languages/scala';
import scss from 'highlight.js/lib/languages/scss';
import swift from 'highlight.js/lib/languages/swift';

export const LATE_LANGUAGES = { csharp, kotlin, lua, perl, php, r, ruby, scala, scss, swift } as const;
