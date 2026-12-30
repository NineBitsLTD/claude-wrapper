# Plan — translate only what somebody reads or hears

Written on 2026-12-29 for version 1.16.1. Status: done in 1.16.2, installed on the same day. The idea under "Later" was not a part of it and is not done.

## Context

Thinking that comes in is translated in every window with the translation on, even if nobody gets it:

- The translation depends on its own menu only: "Translation" and "Thinking", the second is on by default (`opts`, `active` in `server/public/index.html`).
- The voice's "Thinking" item only stops the reading (`voice.thinkingReader`), not the translation.
- The block comes in folded (`thinkingBlock`), but `translation.stream` translates it part by part (`pump`) and once more as a whole at the end (`finish` → `translateBlock`; the Translator remembers most of its sentences).

Thinking from history is already translated only when its block is opened (`translateOnOpen`).

Measured on 2026-12-29 with three windows and a working Claude in each: the Translator kept about one processor core busy in every window.

One shared process with the models for all windows is a task of the Translator (`docs/plans/completed/plan-shared-engine.md` in its repository, done in 1.4.0). This plan does not depend on it.

## Rule

Incoming thinking is translated when the translation and its "Thinking" item are on **and** at least one of these is true:

1. it is read aloud in this window: the voice is on, with its "Thinking" item, and the page is not replaying a run;
2. its block is open.

Otherwise the original stays in the folded block and is translated when the block is opened.

## Steps

- [x] Whether this window reads the block aloud now: `goesOn()` of `voice.thinkingReader()` instead of the planned `voice.reads(cat)`. It also knows that the limit of a reading ("up to 600 characters") is reached: the rest isn't translated for the voice either.
- [x] `translation.stream` has a `wanted()` condition (`seen` or `heard`), checked for every part in `pump()` and in `finish()`. The messages don't go through `stream` and work as before.
- [x] A thinking block that ended without a translation gets `translateOnOpen`, like one from history.
- [x] The block is opened while the thinking comes in: `pump()` starts at once with all of the text so far.
- [x] The voice's "Thinking" is switched on while the thinking comes in: what comes from then on is translated and read, without the beginning. `thinkingReader` doesn't start again: it only gets the new parts.
- [x] The block is folded, or the voice switched off, while the thinking comes in: the translation stops, the request under way is cancelled. The translated beginning stays, the rest is translated when the block is opened again.
- [x] Cancel what nobody waits for: after `TIMEOUT_MS` (120 s) the page gives up, but the Translator goes on and holds up the next requests. The page sends a cancel with the `id`, `extension.js` passes an `AbortSignal` to `api.translate`. Also cancelled: a block folded before its translation came (one from history too), and all requests of a page that is reloaded.

## Later, only if the load is still high

- [ ] Messages in a window that is not visible (`document.hidden`): translate them when it is shown, unless the voice reads them aloud there. Not a part of the first change: the translated message would no longer be ready when the window is opened.

## Verification

- [x] Voice off, blocks folded: no `translate` request is sent for thinking.
- [x] The voice reads thinking, blocks folded: it is translated and read sentence by sentence, as before.
- [x] A folded block is opened during the thinking and after it: the translation appears.
- [x] A page coming back during a run (replay): nothing is read twice, folded blocks are not translated.
- [x] Two windows, the voice's "Thinking" on in one of them: only that one translates.
- [x] The processor time of the extension hosts before and after, written here.

Checked on 2026-12-29 in a separate VS Code with a made-up `claude`, Translator and voice, which wrote down every request and phrase. The processor time with the real Translator and `opus-mt-en-ru`: one folded block of 10 sentences, the voice off, one window, one run each. In Translator 1.4.0 the work is done by its shared process, the extension host does next to nothing:

| Claude Wrapper | With Translator 1.3.0 | With Translator 1.4.0 |
| --- | --- | --- |
| 1.16.1 | 11.3 s | 5.0 s (0.2 s host, 4.8 s shared process) |
| 1.16.2 | 0.0 s | 0.0 s |
| 1.16.2, translated after the block was opened | 3.0 s | 3.5 s |

Also with the real 1.4.0: the voice reads a folded block sentence by sentence, and a block of 30 sentences folded during its translation stops the shared process at once (0.1 s of the processor in the 0.7 s after it, then nothing).

Not measured: three windows with a working Claude, as in "Context".

## Release

- [x] `CLAUDE.md`: the sentence about the translation of thinking.
- [x] `.vscodeignore`: add `docs/**`, or this plan gets into the package.
- [x] Version 1.16.2.
