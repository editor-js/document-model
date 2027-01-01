## Why

Paste only works because `DOMBlockToolAdapter` treats `insertFromPaste` like typing: it inserts `text/plain` as one string into the focused input. Multi-line text ends up in one block, and the `application/x-editor-js` payload that `ClipboardPlugin` writes on copy is never read, so copying and pasting blocks inside the editor loses their structure. [#137](https://github.com/editor-js/document-model/issues/137) ("Paste plugin") lists the requirements carried over from V2. This change delivers the first slice: the EditorJS payload and plain text, placed around the caret.

Paste stays a plugin feature. Core gets no paste-specific code: the plugin reads the clipboard and changes the document only through the public `EditorAPI`. The pieces it needs that are general editing operations come from open proposals rather than from this change:
- `BlocksAPI.merge({ index })` and `getTextKeys` ([#208](https://github.com/editor-js/document-model/pull/208), `merge-blocks-on-delete`). `merge` removes a selection that spans blocks and joins its edges, as typing over such a selection does.
- Per-task undo grouping ([#201](https://github.com/editor-js/document-model/pull/201), `undo-group-by-task`) records all changes of one paste as one undo step.

Copy also has problems that would break paste once the payload is read, or that already hurt users:
- It writes block `id`s, and inserting them again throws `BlockAlreadyExistsError`.
- It writes whole blocks even when the selection is inside one input, so pasting would insert content the user didn't select.
- With a collapsed caret, Ctrl+C still writes the caret's block, and after this change would overwrite the user's clipboard with empty text.

## What Changes

- **`PasteUIEvent` (`ui:paste`)** in `@editorjs/sdk`, modelled on `CopyUIEvent`. `BlocksUI` dispatches it from the blocks holder's native `paste` event and doesn't call `preventDefault()` itself.
- **Native inputs edit natively.** `BlocksUI` no longer prevents `beforeinput` from an `<input>` or `<textarea>` inside a block, and dispatches no `BeforeInputUIEvent` for it. No adapter can bind such an input to the model, so today typing or pasting into one does nothing; the browser now edits it as it would outside the editor.
- **Paste handling in `ClipboardPlugin`.**
  - The plugin subscribes to `ui:paste`. It reads `application/x-editor-js` and falls back to `text/plain`.
    - The payload is treated as untrusted input. Entries are kept only for registered tools with well-formed data, including a valid text node where the tool imports its text; `id` and `plugins` are dropped. Formatting is kept only for registered inline tools with valid ranges. What is inside a tool's data, such as a link's address, is for the tool to check.
    - Plain text becomes inline content when it is one line, and one default-tool block per non-blank line otherwise.
  - The plugin checks every precondition before it calls `preventDefault()`, then makes its calls synchronously in the `ui:paste` handler:
    - A selection in one block is removed with `text.remove`.
    - A selection across blocks, with the same edges as typing over it (#208), is removed with `blocks.merge({ index })` when the content is inline. When the content is blocks, the selected parts are removed and the blocks go between the two edge blocks, which are not joined.
    - Inline content (one line of text, or one pasted block of the caret block's tool with a single text input) is inserted at the caret with its own formatting only.
    - Blocks replace an empty default block, as in V2; otherwise they go before it, after it, or after a `blocks.split` at the caret, depending on where the caret is.
    - With a block selected, the content goes after that block.
  - The caret ends up after the pasted content.
  - With per-task undo grouping, one paste is one undo step.
- **Native fallback.** The plugin leaves the paste to the browser when `clipboardData` is missing, when the target is a native input or there is no caret in the editor, when the clipboard holds nothing usable, or when a precondition fails. The existing `beforeinput` → `insertFromPaste` path, or the browser itself in a native input, then handles it.
- **Copy fixes.**
  - Copy does nothing when the selection is collapsed, so the user's clipboard is kept.
  - A block that the selection only touches the edge of (a drag or triple-click) is left out.
  - The payload holds every block from the first to the last selected block, including blocks without text such as images.
  - **BREAKING (clipboard format):** the payload no longer includes block ids. Each entry holds `name`, `data` and, when non-empty, `plugins`.
  - **BREAKING (clipboard content):** `application/x-editor-js` is written only for a block selection or a selection across two or more blocks. A selection inside one block writes only `text/plain` and `text/html`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `clipboard-plugin`: "Rich clipboard data on copy" changes (collapsed selections, edge trimming, no ids, the payload only for whole-block or multi-block selections). New requirements cover reading and validating paste content, placing it, inline formatting, caret placement, one undo step per paste and native fallback.
- `ui`: "Blocks holder rendering and input capture" forwards native `paste` as `PasteUIEvent`, removes that listener on destroy, and leaves `beforeinput` from native inputs to the browser.
- `sdk`: new requirement for the `PasteUIEvent` contract.

`core` is not modified: the change only uses `EditorAPI` methods that exist on `main` or are added by #208.

## Impact

- **Depends on** (to implement, not to review): [#208](https://github.com/editor-js/document-model/pull/208) for `blocks.merge({ index })` and `blocks.getTextKeys`, and [#201](https://github.com/editor-js/document-model/pull/201) for one undo step per paste. #201 builds on [#211](https://github.com/editor-js/document-model/pull/211) (`add-data-node-operations`), which builds on [#210](https://github.com/editor-js/document-model/pull/210) (`fix-ot-client-convergence`); #208 depends on #201 too. [#217](https://github.com/editor-js/document-model/issues/217) has to be fixed before paste ships: `inline-link` renders any address it is given, and paste lets any web page supply one. This change is not stacked on any of these branches; it only links to them.
- **Packages:**
  - `sdk`: new `PasteUIEvent` in `entities/EventBus/events/ui`.
  - `ui`: `Blocks.ts` adds a `paste` listener and stops preventing `beforeinput` from native inputs.
  - `plugins/clipboard-plugin`: copy rules, paste pipeline, tests, README.
- **Unchanged:** `core`, `model`, `dom-adapters`. The adapter's `insertFromPaste` handling remains the fallback when the plugin is absent or skips a paste.
- **Clipboard format:** third-party readers of `application/x-editor-js` must not expect `id`. Payloads that still contain ids, for example copied before this change, are accepted on paste and the ids are discarded. Copy sends non-empty plugin data to other applications (design R6).
- **Collaboration:** a paste is a sequence of ordinary `EditorAPI` calls (`text.*`, `blocks.split`, `insertMany`, `delete`, `merge`), so no new OT support is needed. It sends more operations than a single insert (design R3).
- **Native inputs:** typing and deleting in an `<input>` or `<textarea>` inside a block start working natively, not only pasting (design D2, R11). Their content was never in the model.
- **Tools:** the plugin decides on a paste before any tool could. Tool-level paste, once tools receive `beforeinput` ([#209](https://github.com/editor-js/document-model/pull/209)), needs an explicit hand-off (design D12).
- **Docs:**
  - `docs/events.md`: add `CopyUIEvent`, `PasteUIEvent` and `KeydownUIEvent` (all currently missing) to the core / UI events table and the summary, and to `docs/diagrams/events-catalog.mmd`.
  - `docs/input-handling.md`: a "Paste" section (the plugin's decision to handle or skip, and the `insertFromPaste` fallback).
  - The plugin's `README.md`, and the `## Purpose` of `openspec/specs/clipboard-plugin/spec.md`, which today describes copy only and isn't updated by the archive fold.
  - No existing document is superseded.
- **Supersedes** the closed [#191](https://github.com/editor-js/document-model/pull/191) proposal (`clipboard-paste-plain-and-editorjs`), written before tunes were replaced by plugin data.
- **Deferred to later changes:**
  - from #137: HTML parsing and sanitizing (R5, R6, R8–R10), the tool `pasteConfig` with tags, patterns and files (R1, R4, R11–R13, R17, R18), read-only mode (R2, which has nothing to attach to yet);
  - cut and drop;
  - copying a selection inside one input with its formatting, so that it pastes back formatted;
  - tools handling paste themselves;
  - replacing empty blocks other than the default one ([#218](https://github.com/editor-js/document-model/issues/218));
  - `insertMany` going on after a block that fails, a separate bug in core ([#219](https://github.com/editor-js/document-model/issues/219), design R13).
