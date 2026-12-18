# Live replies (`streaming`)

A harness that can stream its reply shows it growing in the chat while it is written; Voice speaks finished lines as they
close. This plugin is the switch and the policy: it masks a draft before cutting it (holding back a trailing run that could
start a secret), applies the whole-draft cap and shares one ask per ferret. The contract, the wire and what is built are
[docs/reply-streaming.md](../../../docs/reply-streaming.md).

Off: `streaming: off` under `plugins:` in `config/plugins.yaml`, or `fy plugin off streaming`. Nothing then asks a harness for a
draft and no `draft` frame goes out. On by default.
