/** `fy notify`: tell the owner one thing. Asks raises the notice itself, so it works with the Agenda plugin off. */
import { manifestFragment, verb } from '@ferretry/kernel/manifest';

export default manifestFragment({
  cli: [
    verb('notify', {
      summary: 'tell the owner one thing: a quiet notice; --buzz also buzzes the phone',
      args: [{ name: 'summary', help: 'one line saying what the owner should know', optional: true, variadic: true }],
      options: [
        { flag: '--ferret <id>', help: 'the same as --session', hidden: true },
        { flag: '--body <markdown>', help: 'the longer reading behind the summary, as Markdown' },
        { flag: '--buzz', help: "also buzz the owner's phone" },
        { flag: '--no-ack', help: 'it only tells: the owner has nothing to press, and it goes once they have seen it' },
        {
          flag: '-s, --session <id>',
          help: 'target another session; an agent may notify only for its own (defaults to the current session)',
        },
      ],
    }),
  ],
});
