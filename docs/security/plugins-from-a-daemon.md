---
title: Plugins from a daemon
summary: Someone else's code in a walled frame in your app: what runs, what it can reach, and what it can still do.
---

# Plugins from a daemon

A machine you paired can run plugins **you added** to it. Each has a part that runs in your app: its **client half**. The app
fetches that half from the machine and runs it in a sealed frame. **That is code written by whoever wrote the plugin**, drawn
inside your app. The contract is [plugin-loading.md](../plugin-loading.md); this is the summary.

## What has to be true before it runs

1. **You approved it.** Every new version of an added plugin raises an ask with the full diff. The yes needs your passkey, and
   a ferret cannot give it.
2. **The machine signed it.** The app believes a plugin list only if it is signed by the key of the machine you paired with,
   and runs a half only if the bytes hash to the hash in that signed list.
3. **It is not the app's own business.** Pairing, the passkey screens and the other security-path plugins run from the signed
   app only and are never fetched. An added plugin can never take an id or a route name the app ships.

## Where it runs, and what it can reach

- In a frame with no origin of its own (`sandbox="allow-scripts"`, no `allow-same-origin`): no app storage, no cookies, no
  access to the app's page, no device key, no session.
- Under a policy that denies every ordinary request, form, popup, download and permission. The one difference from an MCP App
  is that scripts may come from a `blob:` URL: the half itself is imported from one.
- It can ask its **own machine** for things under **its own** `/v1/<its id>/` routes, and hear events named `<its id>.…`. The
  app decides each request. It cannot reach another plugin's routes, the kernel's, another machine, or the app.
- Each request goes through the same unlock and passkey rules as any other act you do from that device.

## What is left

- **The signed-release check does not cover it.** The app's signed release protects the app's own files. A half fetched from a
  machine is not one of them. It is trusted because that machine signed it and you approved it, and for nothing else.
- **A half can see everything its view shows.** What its panel is handed, and every answer its own routes give.
- **A frame that escapes the policy can send it out.** Script in an opaque frame can navigate itself, prerender and open a
  WebRTC connection. The app tears the frame down when it navigates, and removes the easy WebRTC spellings, but neither is a
  boundary ([hypermedia](../hypermedia.md#what-the-frame-does-not-close)). A malicious approved half can send out what its own panel was shown.
  What leaves can carry this device's IP address and the time you looked.
- **"A person is acting" is page-wide, not frame-wide.** A write from a frame asks for your passkey as your own act only while a
  person is acting, and the app reads that from the browser's `navigator.userActivation`, which covers the whole page, not one
  frame. So a click or key press **anywhere** on the page (the app's own button, another panel) keeps that window open for a few
  seconds, and a half that sends a write in those seconds asks for your passkey as if you had pressed its button. The prompt is
  still yours to refuse, and the write is still gated to the half's own `/v1/<its id>/` routes, but the prompt can arrive without
  a press in that frame. Outside the window, a write opens no prompt at all.
- **Nothing bounds its CPU or memory.** The watchdogs bound wall-clock time only: a panel that stops answering while visible
  is removed after 30 seconds.
- **A half with its own React** can draw only components without hooks.
- **Approval is the real gate.** A machine you do not trust can sign anything. Do not approve a plugin you did not read.
- **Built-in plugins whose version the app lacks** do not run: the app says "Update the app" instead of fetching them.
