---
title: What this device keeps of what you answered
summary: Answers and chat messages kept until the machine has them; not encrypted.
---

# What this device keeps of what you answered

An agenda answer you give is kept in this browser (`fy-agenda-outbox`, IndexedDB)
from the moment you give it until the machine has it or refuses it, and so are the chat messages you typed and have not
sent (above). **They are not encrypted** — the sealing above covers only the offline copies — so anyone holding your
unlocked phone, or code running on this origin, can read them. An answer is stored first and sent after, under one request
id the machine uses to apply it once. They are deleted when the machine has the answer or refuses it, and **wiped only by
your own unpair** — never by a refusal or a closed session, which a relay can forge. If this browser cannot store an answer
(a private window, a full disk), the app says it is not saved and it goes only while that page stays open.
