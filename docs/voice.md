# Voice

Voice has two jobs, and they are kept apart. **Dictation** turns your speech into text in the message box and you press Send.
**Voice mode** is a hands-free spoken conversation with one ferret: the machine listens, sends each turn after a pause, and
speaks the ferret's `<voice>` lines back. This page is the index; each part has its own document in [docs/voice/](voice/).

| Document                                | What it owns                                                                                                                                                                                  |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Dictation](voice/dictation.md)         | The three dictation engines (Parakeet 110M, Google live words, browser voice), the review box, which engine a device uses                                                                     |
| [Voice mode](voice/voice-mode.md)       | The inline Talk controls (no overlay), machine-only listening (no phone engine), barge-in, first-run setup, pause detection, the agent gate (do ferrets speak `<voice>` lines?), what is open |
| [The stream](voice/stream.md)           | `GET /v1/voice/stream`: the sealed constant-shape audio stream between a device and the machine                                                                                               |
| [The reply voice](voice/reply-voice.md) | Kokoro and ElevenLabs on the machine, the `<voice>` tag, Read aloud on a message, and Auto-read of a finished turn                                                                            |
| [The machine's engine](voice/host.md)   | The machine's speech models: install, load, memory, and the native host process                                                                                                               |
| [Clean-up](voice/clean-up.md)           | Prompts you can edit, the debug and transcription-log tools, and where the time goes                                                                                                          |

Where to start: **dictation never sends microphone audio to your daemon** (read [Dictation](voice/dictation.md)); **voice mode
and Talk to test do, on purpose**, over the stream only, sealed end to end and never stored (read [The stream](voice/stream.md)).
