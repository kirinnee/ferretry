/** What sends something out. Reading a page goes, and so does everything on this computer itself. */
import type { AutoRule as Rule } from '../../../contract/index.ts';
import type { Arg } from './judge.ts';
import { FILED, KEYED } from './places.ts';
import { apart, long, operands, type Check, valuesOf } from './run.ts';

const HERE = /^(?:https?:\/\/)?(?:localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0)(?:[:/?#]|$)/iu;
/** Where a cloud tells a computer its own keys. */
const OWN_KEYS = /^(?:https?:\/\/)?(?:169\.254\.169\.254|metadata\.)/iu;

/** A page read from the web asks when its address carries a key or a file out, or shows one. */
export function readsPage(address: Arg, stop: (rule: Rule) => never): void {
  if (OWN_KEYS.test(address.text)) stop('keys');
  if (address.text.includes(KEYED) || address.text.includes(FILED)) stop('sends');
}

export const curl: Check = given => {
  const run = { ...given, args: apart(given.args, 'oHAewmXrDcCdFTKuxbQEtyYzPUh') };
  const { judge } = run;
  const taking =
    '-o -H -A -e -w -m -X -r -D -c -C -b -d -F -T -u -K -x -E --output --header --user-agent --referer --write-out --max-time --connect-timeout --retry --retry-delay --request --range --resolve --dump-header --url --cookie-jar --limit-rate --proto --output-dir --max-redirs --retry-max-time --cacert --data --data-raw --data-binary --data-urlencode --json --form --form-string --upload-file --user --cookie --proxy --config'.split(
      ' ',
    );
  for (const path of valuesOf(run.args, '-o', '--output', '-D', '--dump-header', '-c', '--cookie-jar', '--output-dir'))
    if (path.text !== '-') judge.replaces(path);
  const addresses = [...operands(run.args, taking), ...valuesOf(run.args, '--url')];
  for (const file of addresses) if (/^file:/iu.test(file.text)) judge.reads({ ...file, text: file.text.slice(7) });
  for (const address of addresses) readsPage(address, rule => judge.stop(rule));
  if (addresses.length > 0 && addresses.every(address => HERE.test(address.text))) return;
  if (valuesOf(run.args, '-X', '--request').some(method => !/^(?:GET|HEAD|OPTIONS)$/iu.test(method.text)))
    judge.stop('sends');
  const body = /^(?:-[dFT]|--(?:data(?:-\w+)?|json|form(?:-string)?|upload-file))(?:=|$)/u;
  if (run.args.some(arg => body.test(arg.text) || arg.text.includes(KEYED) || arg.text.includes(FILED)))
    judge.stop('sends');
  for (const told of valuesOf(run.args, '-H', '--header', '-b', '--cookie'))
    if (told.text.startsWith('@') || /^(?:authorization|cookie|x-api-key|proxy-)/iu.test(told.text))
      judge.stop('sends');
  if (run.args.some(arg => /^(?:-[uKn]|--(?:user|config|netrc.*))(?:=|$)/u.test(arg.text))) judge.stop('sends');
};

/** `http POST https://… name=value` (httpie, xh): with a value and no verb it is a POST too. `:3000/x` is this computer. */
export const httpie: Check = run => {
  const { judge } = run;
  const taking =
    '-a --auth -A --auth-type -o --output --session -s --style -p --print --timeout --proxy --verify'.split(' ');
  for (const path of valuesOf(run.args, '-o', '--output')) judge.writes(path);
  const words = operands(run.args, taking);
  const verb = words.length > 1 && /^[A-Za-z]+$/u.test(words[0]?.text ?? '') ? words[0]?.text : undefined;
  const [address, ...items] = verb === undefined ? words : words.slice(1);
  if (address === undefined || /^:(?:\d|\/|$)/u.test(address.text)) return;
  readsPage(address, rule => judge.stop(rule));
  if (HERE.test(address.text)) return;
  if (
    (verb !== undefined && !/^(?:GET|HEAD|OPTIONS)$/iu.test(verb)) ||
    items.some(item => /^(?:authorization|cookie|x-api-key|proxy-)|^[^=:@]*(?::=|=(?!=)|@)/iu.test(item.text)) ||
    run.args.some(arg => /^(?:-a|--auth(?:=.*)?)$/u.test(arg.text))
  )
    judge.stop('sends');
};

export const wget: Check = given => {
  const run = { ...given, args: apart(given.args, 'OPoaetTUiBlQADRXIwn') };
  const { judge } = run;
  for (const path of valuesOf(run.args, '-O', '--output-document', '-P', '--directory-prefix', '-o', '--output-file'))
    if (path.text !== '-') judge.writes(path);
  const addresses = operands(run.args, ['-O', '-P', '-o', '-t', '-T', '-U', '-a', '-l', '-w']);
  for (const address of addresses) readsPage(address, rule => judge.stop(rule));
  if (addresses.length > 0 && addresses.every(address => HERE.test(address.text))) return;
  if (
    long(
      run,
      '--post-data',
      '--post-file',
      '--method',
      '--body-data',
      '--body-file',
      '--header',
      '--user',
      '--password',
    )
  )
    judge.stop('sends');
};
