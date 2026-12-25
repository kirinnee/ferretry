---
title: Faces: a front of the app written by a ferret
summary: A ferret's code draws the whole front of your app: what holds it, what it is told, what this device keeps, and what is not protected.
---

# Faces: a front of the app written by a ferret

A **face** is one text file a ferret wrote. Press **Use this look** under its preview and it draws the whole front of the app on that
device. **Only your own ferrets write a look, and it is off until your press.** How to write one is [fy-face.md](../fy-face.md); this page is what holds it.

| What a look can not do | What you should not do |
| --- | --- |
| Answer, approve, sign in, send or type for you | Type a password or a code because a look asks for it. Real questions come only in our own windows |

## Before it runs

- **Off until a press.** Where nobody pressed **Use this look**, nothing of a face runs as the front of the app and nothing of it is kept. No reload, no old
  chat and no other device turns one on.
- **Your press copies the file.** When the ferret changes its file later, your look does not change. A new version needs a new press.
- The preview in the chat runs in the same sealed frame, with made-up ferrets. On a device that asks for less motion no preview starts by itself: a line stands there first, and you press **Show it**.

## The walls

1. **The frame.** `/fy-face.html`, `sandbox="allow-scripts"`, no origin of its own. Its policy denies every request and lets exactly one script run, ours, by
   its hash. No byte of a face is code in that document.
2. **The Worker.** The face's code runs in a Worker made from the frame's own memory. It inherits the policy. Before its first line, everything that
   sends, stores, starts another Worker or reaches the graphics chip is taken away; a face that stands in the way of that does not start.
3. **The drawer.** What comes back is text. It is read into a document that does nothing, and only what stands on the lists is made anew in ours: elements,
   attributes, properties, functions. Whole kinds are missing on purpose: links, text fields, addresses, sound, `!important`.
4. **The cost.** In Safari and Firefox a sealed frame shares its process with the app, so a drawing alone could hold the app. Every drawing is counted before it
   is laid out and weighed before it is painted, and refused over the limits (`FACE_LIMITS`). The limits are measured in real browsers by
   `packages/app/tests/face-proof/cost.ts`.
5. **The end.** A face is ended when its code says nothing for 5 seconds, when it sends a flood of messages, and when the app itself stood still for more than 3
   of the last 15 seconds. Time in which the app was behind another one, or the computer slept, does not count. Then the Normal look comes back with one sentence.

## What it is told

- **Of each ferret:** a made-up number, a callsign of ours or "Ferret 3" (our own sessions keep their name, such as `warden-00002A`), its state, the whole minutes in it, the family of its
  harness, whose helper it is, and how many asks it has.
- **Of the app:** how many things wait for you in all, which chat is open, the size of the window, phone or not, dark or not, and "reduce motion".
- **Of you:** where on its own drawing you pressed, and arrows, Space and Enter. Never a letter.
- **By itself** its code can read the clock and the time zone of the browser.
- **Never:** titles, chat words, projects, folders, real ids. What it knows it can tell nobody, the ferret that wrote it included.

## What it can do

- **By itself, without your press:** open or close a ferret's chat, or go to Home, Agenda or Board, at most four times a second.
- **It can not:** answer, approve, sign in, send or type. The chat you see in a look is ours, laid over the frame.
- **It is hidden** while a window of the app asks you something, and in Settings. While the chat open in it has an open ask only the look goes: our chat stays, over the whole window, with the ferret's name and **Back**. When it hides or comes back, nothing takes a press
  until 750 ms have passed without one, so a finger that is still tapping presses nothing. **Asks of other ferrets do not hide it:** they only count on a button of ours beside **Normal look**, which opens the list of them.
- **A reload** shows the look again when it was on the screen in this tab. A link, a notification or an address you open shows its own page; the corner brings you back to the look.
- **Normal look** is always in the corner, above the face. `/look` in the address does the same. After a start that did not end well, or three starts in a minute, the app opens in the Normal
  look by itself.

## What this device keeps, and how it goes

In this browser only, not encrypted, never sent. **Normal look only turns a look off: its text stays.** Two ways to delete it, and both delete all six names below:

1. Press **Remove this look** in the menu in the corner, or in the line that comes right after **Normal look**.
2. Later, open the address `/look`: the same line stands there as long as a look is kept.

| What | Name in the browser | Goes when |
| --- | --- | --- |
| The text of the look and of the one before it. A ferret wrote it, so it may hold names of your work | `fy.face.look.v1` | you press **Remove this look**, or you unpair the computer it was chosen on |
| The id of that computer, for each of the two | `fy.face.computer.v1` | with the look |
| Two marks for a start that went wrong | `fy.face.starting.v1`, `fy.face.opens.v1` | with the look; the first also at every good end |
| The mark that a look was on the screen of this tab, so that a reload shows it again | `fy.face.shown.v1` | with the look, or with the tab |
| A made-up number of this tab | `fy.face.tab.v1` | you press **Remove this look**, or the tab is closed |

If the app did not know the computer when you pressed **Use this look**, unpairing deletes nothing: the look stays until you remove it.

## What is not protected

- **A face can lie in its own picture.** It can draw a wrong number, hide that something waits for you, or draw something that looks like our screen. The buttons in the corner and the number there are ours: trust
  those.
- **A look can flash or flicker.** Nothing stops that, and "reduce motion" is a request to it, not a wall. If flashing harms you, do not use a look.
- **A heavy look inside the limits can make the app stutter** in Safari and Firefox: up to about half a second at a time on a computer, perhaps longer on a phone. The limits take a phone to be four times
  slower than a Mac, which is a guess.
- **WebRTC in Safari is not tested.** We know of no way to it past the policy and the Worker, and Chrome and Firefox were tested; the Macs we test on have no WebRTC.
- **A `transition` may last for ever.** Its length has no end; it moves only `transform`, `opacity` and colours.
- **Code that is refused again and again is not ended.** The longest pause of the app beside it was 29 ms in Safari, 28 ms in Chrome and 14 ms in Firefox.
- **Memory is watched only by time.** A face that eats memory falls silent and is ended after 6 to 9 seconds. A phone may close the whole page before that; the next start is then in the Normal look.
