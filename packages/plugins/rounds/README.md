# Loops (`rounds`)

The owner's switch for loops: the rounds that build and review a task (`fy round …`) and the loop files (`fy loop …`). A loop starts
many ferrets, so it is **off** until its own line says `rounds: on` in `config/plugins.yaml` (`fy plugin on rounds`, or Settings,
Plugins, Loops). No other line turns it on.

It holds no data. The rows, the loop files and the runner belong to the plugin [`loops`](../loops) ("Watches" on screen), which is on by
itself and runs watches alone. See [docs/board.md](../../../docs/board.md).
