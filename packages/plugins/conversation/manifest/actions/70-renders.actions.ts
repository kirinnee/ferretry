/** How a message is written: `fy render guide` and `fy render check`, and what `fy render <file>` answers since no picture is saved any more. */
import { verb } from '@ferretry/kernel/manifest';
import { fragment } from '../kit.ts';

export default fragment({
  cli: [
    verb('render', {
      summary: 'how to write a rich message, as `fy render guide`; no picture is saved any more',
      args: [
        { name: 'file', help: 'a picture once saved here: the answer says what to write instead', optional: true },
      ],
    }),
    verb('render guide', {
      summary: 'how to write a rich message: its parts, the references and the files it shows',
      args: [
        {
          name: 'topic',
          help: 'terminal, human, chart, graph, sequence, state, references, files, image, video, audio, pdf, map, interactive',
          optional: true,
        },
      ],
    }),
    verb('render check', {
      summary: 'check a message or a .dh.md file for problems: prints line N: for each, exits 1 on an error',
      args: [
        {
          name: 'file',
          help: 'a file holding the message, a .dh.md file (checked as a file), or - for standard input',
        },
      ],
    }),
  ],
});
