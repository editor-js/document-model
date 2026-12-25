## Context

- `BlocksUI` (`packages/ui/src/Blocks/Blocks.ts`) listens on the contenteditable blocks holder:
  - It forwards `keydown` as `KeydownUIEvent`. Plugins act first, and `BlocksUI` skips its own handling when a plugin called `preventDefault()`.
  - It forwards `copy` as `CopyUIEvent` without calling `preventDefault()`.
  - It turns every `beforeinput` into `BeforeInputUIEvent` and always calls `preventDefault()`, including when the target is a native `<input>` or `<textarea>`; for those it reads `data` from `e.data`.
  - It has no `paste` listener.
- Native inputs inside a block can't be model inputs: `DOMBlockToolAdapter.setInput` throws for `HTMLInputElement` and `HTMLTextAreaElement`. A `beforeinput` from one has no target ranges in a model input, so no adapter acts on it, and because `BlocksUI` prevented it, the browser doesn't either. Today typing or pasting into such an input does nothing.
- `DOMBlockToolAdapter` handles `insertFromPaste` like typing: it deletes the selected text in its own input, then calls `api.text.insert` with `text/plain`. The browser fires `paste` before `beforeinput`, and calling `preventDefault()` on `paste` stops `beforeinput` from firing. So whether the plugin handles a paste decides which of the two paths runs.
- `ClipboardPlugin` writes `{ blocks: api.selection.selectedBlocks }`:
  - `selectedBlocks` (`SelectionManager.ts`) returns the whole serialized block, ids included, for each block that has a segment in the selection. Blocks without text inputs have no segment and are left out. For a collapsed caret it returns the caret's block, so Ctrl+C with nothing selected still reaches the plugin.
  - Serialized blocks always carry a `plugins` object, empty when no plugin stored data.
  - `EditorDocument.addBlock` throws `BlockAlreadyExistsError` for a duplicate id; without an id, the model generates one.
- The `plugin-block-data` spec treats a block created by `split` as new: it gets no plugin data.
- `api.selection.caretIndex` is a `TextIndex` (one segment per input the selection touches, each `{ blockIndex, dataKey, textRange }`), a `BlockIndex`, or `null`:
  - Segments come from inputs the DOM range *intersects*. A range that ends at offset 0 of the next block's input (a drag or triple-click) yields a collapsed `[0, 0]` segment in that block; a range that starts at the very end of an input yields a collapsed `[len, len]` segment.
  - The index is updated on `selectionchange`. After local block changes it keeps the old block positions until the caret is moved again.
- `blocks.split` follows Enter:
  - at offset 0 of the first input it inserts an empty block before;
  - at the end of the last input it inserts an empty block after;
  - otherwise it removes the rest of the split input and every later input from the block. With `canBeSplit`, they become a new block of the same tool; without it, their text is joined into one new default block, so later inputs lose their structure.
- `text.insert` takes a plain string, and the inserted text takes the formatting of the run it lands in. `text.format` and `text.unformat` apply or remove one inline tool on a range; `text.getFragments` reads the fragments of a range.
- `BlockToolFacade.importTextContent(value, fragments)` turns text into a tool's data through `conversionConfig.import`, and throws if the tool has none.
- Plugins are constructed before tools are loaded (`core/src/index.ts`), and learn about block and inline tools from `core:tool:loaded`, as `shortcuts-plugin` does.
- `BlockNode` turns block data into nodes, joining nested keys with `.` into key paths. A block tool's `render()` is awaited by `BlockRenderer`, and its errors are only logged, so a block with data its tool can't render stays in the model.
- Inline tools turn fragment data into DOM. `inline-link` sets `href` from `data.href` without checking the scheme ([#217](https://github.com/editor-js/document-model/issues/217)).
- `blocks.insertMany` adds the blocks one by one. When one of them throws, the blocks before it stay and the ones after it are not inserted.
- Open proposals this design uses:
  - [#208](https://github.com/editor-js/document-model/pull/208) `merge-blocks-on-delete`:
    - `blocks.merge({ index })` removes a range that spans blocks and joins its edges. It returns `MergeResult` `{ block, key, offset }`, where `block` is the **id** of the block that survives: the start block, or the end block when the start block was already empty before the merge (its Decision 4). The surviving block keeps only what the absorbed block's `conversionConfig.export` carries.
    - Its next-block rule (Decision 7) decides when a selection that ends at the start of the next block reaches into that block. The DOM adapter applies it to typing and deleting.
    - `blocks.getTextKeys({ block })` lists a block's text inputs from the model, in the model's data order.
    - Its D6 describes the formatting clean-up after appending text: `getFragments` and `unformat` over exactly the inserted range, then `format` the content's own fragments.
  - [#201](https://github.com/editor-js/document-model/pull/201) `undo-group-by-task`: all local changes made in one browser task are one undo step, in core's and in collaboration's undo managers. Its R7: undoing a text removal re-inserts the text without its formatting. It builds on [#211](https://github.com/editor-js/document-model/pull/211) `add-data-node-operations`, which builds on [#210](https://github.com/editor-js/document-model/pull/210) `fix-ot-client-convergence`.
  - [#209](https://github.com/editor-js/document-model/pull/209) `add-tool-input-events`: tools receive `keydown`, and later possibly `beforeinput`, as DOM events on their inputs.
  - [#213](https://github.com/editor-js/document-model/pull/213) `internal-node-ids`: a caret whose block is removed has no index, so `caretIndex` is `null`.

## Goals / Non-Goals

**Goals:**
- Paste `application/x-editor-js` blocks and multi-line plain text as blocks; paste one line of text inline.
- Place content predictably around the caret, without leaving empty default blocks behind and without joining or removing blocks the user didn't select.
- One paste is one undo step.
- Keep core free of paste logic: the plugin uses only `EditorAPI`.
- Treat the clipboard as untrusted input, and check every precondition before changing the document.
- Fall back to the native path whenever the plugin can't handle the paste, and make the native path work in native inputs.
- Make copy safe to paste back: no ids, no whole-block payload for a selection inside one block, no clipboard overwrite when nothing is selected, and no block the selection only touches the edge of.

**Non-Goals** (everything [#137](https://github.com/editor-js/document-model/issues/137) lists beyond plain text and `x-editor-js`, plus):
- HTML parsing and sanitizing; `text/html` is not read.
- The tool `pasteConfig` (tags, patterns, files).
- Read-only mode.
- Cut and drop.
- Clipping partially selected edge blocks when copying across blocks.
- Copying a selection inside one input with its formatting (an inline payload). Today such a copy pastes back as plain text.
- Tools handling paste in their own inputs (see D12).
- Connecting native inputs to the model.
- Checking link addresses. Only the inline tool knows which of its data is an address, so `inline-link` does it ([#217](https://github.com/editor-js/document-model/issues/217)).
- Replacing empty blocks other than the default one, which needs a way to tell that a block is really empty ([#218](https://github.com/editor-js/document-model/issues/218)).

## Decisions

### D1. Paste lives in `ClipboardPlugin`

Copy and paste share the `application/x-editor-js` format, so one package owns both ends of it. The plugin only calls `EditorAPI`; core and the model get nothing paste-specific.

*Rejected:* a separate `paste-plugin` package. It would split one format across two packages and duplicate the tool bookkeeping. *Rejected:* a core method such as `api.document.insertContent(index, blocks)`. Placement depends on paste policy (when to inline, when to replace a block), which is plugin logic.

### D2. `BlocksUI` forwards `paste`, and leaves native inputs to the browser

- `BlocksUI` dispatches `PasteUIEvent({ nativeEvent })` from the holder's `paste` listener and does not call `preventDefault()`, like `copy`. The plugin calls `preventDefault()` only once it has decided to handle the paste. When it doesn't, the browser fires `beforeinput` with `insertFromPaste`, and the adapter's existing path runs.
- `BlocksUI` no longer calls `preventDefault()` on a `beforeinput` whose target is a native input, and dispatches no `BeforeInputUIEvent` for it. No adapter can act on such an event, so preventing it only made typing and pasting in native inputs do nothing. The browser now edits the input natively, as it does outside the editor. The `isNativeInput` branch that read `e.data` goes away with it.

*Rejected:* only special-casing paste into native inputs. Typing there is broken the same way, and the fix is the same line.

### D3. Three stages: read, check, apply

```
ui:paste ─▶ #onPaste(e)
             ├─ no clipboardData, or target is a native input ─────▶ return (native path)
             ├─ selection = normalize(api.selection.caretIndex)
             │     null ───────────────────────────────────────────▶ return (native path)
             ├─ content = read(clipboardData, tools, defaultTool)        pure
             │     → { kind: 'inline', value, fragments } | { kind: 'blocks', blocks } | null
             │     null ───────────────────────────────────────────▶ return (native path)
             ├─ plan = plan(content, selection, facts)                   pure, may return null
             │     null ───────────────────────────────────────────▶ return (native path)
             ├─ nativeEvent.preventDefault()
             ├─ end = apply(plan)                                        EditorAPI calls only
             └─ requestAnimationFrame(() => placeCaret(end))
```

- `read` (`src/paste/read.ts`) is a pure function of the clipboard strings and the known tools.
- `plan` (`src/paste/plan.ts`) decides **what** to do: which selection branch, which placement row, which blocks to insert. It reads the facts it needs through the API beforehand (block ids, tool names, text keys, text lengths), checks every precondition (D10), and returns `null` when one fails.
- `apply` (`src/paste/apply.ts`) makes the calls. Values that only exist once earlier calls have run are computed here: the junction returned by `merge`, the fragments inherited by the inserted text (D9), and the id of the last pasted block (D13). It is the only code that changes the document.

*Rejected:* one method that reads and mutates as it goes. It can't decide to fall back before it has changed the document.

### D4. Reading the clipboard

1. **`application/x-editor-js`**, if present. Parse with `JSON.parse` in `try/catch`, and validate each entry (D5). Each kept entry becomes `{ name, data }`: `id`, `plugins` and any other keys are dropped. If no entry is kept, go on to `text/plain`. A V2 payload, a top-level array of `{ tool, data }`, has no `blocks` array and falls back to `text/plain` too.
2. **`text/plain`**. Split on `\r\n`, `\r` and `\n`, and drop blank lines (only whitespace).
   - No line left → `null`.
   - One line → inline `{ value: line, fragments: [] }`.
   - Several lines → one block per line, `{ name: defaultBlock, data: defaultFacade.importTextContent(line, []) }`. `importTextContent` is called inside `try/catch`; if it throws (no `conversionConfig.import`, or an import function that fails), `read` returns `null`.

Pasted blocks get no plugin data, for the same reason `split` gives none to the block it creates: the block is new, and plugin data such as comments or review state belongs to the block it was copied from. Copy still writes non-empty `plugins` (D11).

### D5. Validating payload entries

The clipboard can be written by any page, so a payload entry is untrusted. An entry is kept only when:
- `name` is a string naming a registered block tool;
- `data` is a plain object (not an array, not `null`);
- no key in `data`, at any level and inside fragments' data too, contains `.` or is the name of an `Object.prototype` property (`key in Object.prototype`: `__proto__`, `constructor`, `toString` and so on). The first would be read as a key path; the second could reach a prototype in code that merges or assigns the data;
- every text node in `data` (an object whose `NODE_TYPE_HIDDEN_PROP` is `BlockChildType.Text`) has a string `value` and a `fragments` array;
- when the tool's `conversionConfig.import` is a key path, `data` holds a valid text node at that path. This catches data such as `{}` or a V2-style `{ text: "plain string" }`, which would become a value node where the tool expects a text input.

The check runs in `try/catch`, and an entry whose check throws is dropped. There is no limit on nesting: data too deep to walk overflows the stack during the check, before the document is changed. Registered tools are kept in a `Map`, so a `name` such as `constructor` doesn't find anything either.

Fragments are then cleaned (D6). Other values in `data` are passed to the tool as they are. Tools already receive saved data this way; on paste the data comes from outside, which R9 records.

### D6. Cleaning fragments

A fragment of a text node is kept only when:
- its `tool` names a registered inline tool;
- its `range` is two integers with `0 <= start < end <= value.length`;
- its `data`, if present, is a plain object.

Text whose fragments are dropped is kept, unformatted. The values inside a fragment's `data` are not checked: they belong to the inline tool.

*Rejected:* checking link addresses here, for example every `href`. Nothing guarantees that a tool keeps an address under that key, and the same data also reaches the tool from saved documents and collaborators, where the plugin isn't involved. The tool has to be safe by itself, so `inline-link` is fixed first ([#217](https://github.com/editor-js/document-model/issues/217)).

### D7. Normalizing the selection

`normalize` turns `caretIndex` into one of:
- `null`: `caretIndex` is `null`, or an `Index` that is neither a `TextIndex` nor a `BlockIndex`. The plugin leaves the paste to the browser.
- **block**: a `BlockIndex` `b`.
- **text**: a `TextIndex` whose segments are trimmed first:
  - #208's next-block rule applies, so pasting and typing over the same selection change the same blocks. The last segment is dropped when it is collapsed at offset 0 of the first text input of its block, the selection starts at offset 0 of the first text input of its block, at least one of the remaining segments is not collapsed, and no block without text inputs lies between that segment's block and the one before it.
  - So a triple-clicked paragraph doesn't reach into the next block. A selection from "Hel|lo" to the start of the next block does, and so does one covering only a block boundary. The first segment is never dropped.

  The result is classified by its remaining segments:
  - **caret**: one collapsed segment;
  - **in-input**: one non-collapsed segment;
  - **in-block**: several segments, all in one block;
  - **cross-block**: segments in two or more blocks. This includes a selection covering only a block boundary (`A[len, len]`, `B[0, 0]`), which therefore behaves like typing over it: inline content joins A and B, block content goes between them.

Copy has its own rule for the edges (D11): it removes nothing, so it only has to leave out blocks the user didn't select.

### D8. Placement

**Block selection.** When the selection is **block** `b`, the content is inserted as blocks at `b + 1`, inline content wrapped as one default-tool block. Nothing below applies.

**Clearing a text selection:**
- **caret:** the junction is the caret.
- **in-input:** `text.remove` the range; the junction is its start.
- **in-block:** `text.remove` each segment's range, last segment first, so earlier offsets stay valid; the junction is the first segment's start.
- **cross-block, inline content:** `blocks.merge({ index })` (#208), with an index built from the **trimmed** segments (`Index.fromCompositeSegments`), not `caretIndex` itself. It removes the range and the blocks between and joins the edges, as typing over the selection would. The junction is `MergeResult`; its `block` id is turned into an index with `getIndexById`. The content is inserted there inline (D9), whatever its tool.
- **cross-block, block content:** the edges are **not** joined. With the trimmed range from `(A, kA, s)` to `(B, kB, e)`:
  1. resolve the ids of A, B and every block between them, by index range, so blocks without text inputs are included;
  2. remove `[s, end]` from `kA`, and empty every later input of A that the range covers;
  3. remove `[0, e]` from `kB`, and empty every earlier input of B that the range covers;
  4. `blocks.delete` each block between, by id;
  5. `insertMany` right after A;
  6. delete A or B if it is an empty default block.

  The placement table doesn't apply. An edge block of any other tool stays, even with no text left.

  *Rejected:* `merge({ index })` followed by block placement. `merge` converts B into the surviving block, so B's tool and everything outside its export (a quote's caption, even when it wasn't selected) would be lost.

**Placing at the junction** (caret, in-input and in-block selections). Let `H` be the block at the junction, `b` its index, `k` the input, `o` the offset, `len` the input's length, and `keys = getTextKeys({ block: b })`. A block is an **empty default block** when its tool is the default tool and all its text inputs are empty. Checked in order:

| Content | Condition | Calls |
|---|---|---|
| inline | always | `text.insert` at `o`, then D9 |
| one block | its tool is `H`'s tool and its `data` holds exactly one text node | as inline, with that node's `value` and `fragments` |
| blocks | `H` is an empty default block | `insertMany` at `b + 1`, then `blocks.delete(H)` |
| blocks | `o === len`, and every input after `k` in `keys` is empty | `insertMany` at `b + 1` |
| blocks | `o === 0`, and every input before `k` in `keys` is empty | `insertMany` at `b` |
| blocks | otherwise | `blocks.split` at `(b, k, o)`, `insertMany` at `b + 1` |

An empty block is deleted after the insert, so collaborators never see a document without blocks. The block at the junction is never merged into another block, and is removed only when it is an empty default block.

Only the default block is replaced, as in V2 (R16 of #137). A block of another tool with no text can still hold content, such as an image with an empty caption, and nothing tells the plugin whether it does. So an empty header stays, with the pasted blocks after it. [#218](https://github.com/editor-js/document-model/issues/218) is about replacing any empty block.

The last row of the table is Enter followed by an insert, with Enter's rules: for a tool without `canBeSplit` (such as `header`) the second part becomes a default block, and for such a tool with several inputs, the inputs after the caret lose their structure ([R10]).

*Rejected:* split at the caret, insert, then join both edges with `blocks.merge({ block })`. Joining the split-off tail into the last pasted block drops the tail's other inputs, and it creates and removes blocks for a one-line paste.

### D9. Inline formatting

`text.insert` makes the inserted text take the formatting of the run it lands in. For both plain text and payload text, after the insert at `o` of `n` characters, in `apply`:
1. for each inline tool `text.getFragments` reports over `[o, o + n)`, `text.unformat` exactly that range;
2. `text.format` each cleaned fragment of the content, shifted by `o`.

So pasted text keeps its own formatting and nothing else. This follows #208's D6 clean-up and uses only public `TextAPI` methods.

### D10. Checking before changing

`plan` returns `null`, and the paste falls back, when a precondition fails:
- a segment's block or key doesn't resolve (`getIdByIndex`, `getTextKeys`);
- inline content must be wrapped as a default block (block selection) and the default tool's `importTextContent` throws.

Values computed during `apply` can't be checked in advance. `apply` runs inside `try/catch`: an unexpected error is logged with `console.error` and the remaining calls are skipped. Changes made before the error stay, and are undone in one step like the rest.

### D11. What copy writes

- Copy leaves out an edge block that the selection only touches: a first block whose only segment is collapsed at the end of its input, and a last block whose only segment is collapsed at offset 0 of its input, wherever the selection starts. Each is left out only if a non-collapsed segment remains. Unlike paste (D7), copying from "Hel|lo" to the start of the next block must not put that whole block on the clipboard.
- It returns without `preventDefault()` when nothing non-collapsed is selected, so the browser handles the empty copy and the user's clipboard is kept.
- `application/x-editor-js` is written only when the selection is a `BlockIndex`, or a `TextIndex` that covers two or more blocks after that. Otherwise only `text/plain` and `text/html` are written.
- The covered blocks are the whole index range between the edges, less an edge block that was left out. Blocks without text inputs (an image or a delimiter) are included, also when they are next to an edge block that was left out: a paragraph, an image, and the untouched start of the next block give the paragraph and the image. The payload is built from the blocks' serialized data, not from `selectedBlocks`, which includes untouched edge blocks and skips blocks without text.
- Each entry is `{ name, data }`, plus `plugins` when the block's plugin data is non-empty. No `id`.

*Rejected:* clipping edge blocks to the selected text. It's the right long-term fix but needs to know which data each tool's text lives in (R1).

### D12. The plugin decides before tools

The plugin decides on every paste in the editor, and a handled paste never reaches `beforeinput`. If tools get `beforeinput` forwarded ([#209](https://github.com/editor-js/document-model/pull/209)), a tool would therefore never see a paste the plugin handled. When tool-level paste is designed, it needs an explicit hand-off, for example a cancelable event on the tool's input dispatched before the plugin decides. This change doesn't add one.

### D13. Caret after the paste

`apply` returns where the content ends:
- inline: the block id, key and `o + n`;
- blocks: the id of the last pasted block, read with `getIdByIndex` right after `insertMany`.

The caret is placed in `requestAnimationFrame`, as `BlockToolAdapter` does after a split. The callback resolves the block's current index with `getIndexById`, takes the last of `getTextKeys`, and calls `api.selection.getCaret()?.update(Index.text([{ blockIndex, dataKey, textRange: [end, end] }]))`, with `end` from `text.get` for blocks. If the block is gone or has no text input, the caret isn't moved. The plugin cancels a pending frame on `destroy()`.

The frame only waits for tools that attach their inputs synchronously in `render()`. For a tool that renders asynchronously, the model caret is still set; the DOM caret follows once its inputs are attached, or not at all.

### D14. One paste, one undo step

Every call in D8–D9 runs synchronously in the `ui:paste` handler. With #201, both core's and collaboration's undo managers record them as one step. Effects of #201's rules:
- a one-character inline paste right after typing joins the typing step;
- a keystroke already queued in the same task joins the paste's step;
- undoing restores removed text without its formatting (#201's R7), see R8.

## Risks / Trade-offs

- **[R1] A partial selection across blocks still copies whole blocks.** Selecting from the middle of block 1 to the middle of block 2 pastes both blocks in full. → Known limitation until copy clips edge blocks.
- **[R2] Only one block of the same tool is pasted inline.** Pasting a paragraph into the middle of a heading splits the heading, and the second part becomes a paragraph. → Matches V2 (R15), and Enter's existing rule.
- **[R3] Several operations per paste.** Formatting is `1 + unformat + format` operations, and a paste over a selection across blocks is several removes and deletes. → One undo step locally; collaborators get ordinary operations. A `text.insert` that takes fragments would be a general `TextAPI` addition, not part of this change.
- **[R4] Blank lines are dropped.** → Matches V2 and avoids runs of empty blocks; easy to change in `read`.
- **[R5] Missed `core:tool:loaded` events.** → Plugins are constructed before tools are loaded, the same assumption `shortcuts-plugin` makes. A test pins it.
- **[R6] Copy writes plugin data to other applications.** Comments or other plugin data leave the editor with the payload. → Kept so that other readers see complete blocks; paste drops it. A per-plugin opt-out can be added if it matters.
- **[R7] Breaking clipboard format (no ids).** → Nothing in the repository reads ids from the payload; paste accepts payloads with ids.
- **[R8] Undo loses formatting of removed text.** A paste that removes formatted text, or splits a block with formatting after the caret, is undone without that formatting. → Inherited from #201's R7; it applies to typing over a selection and to Enter in the same way.
- **[R9] Tools receive untrusted data on paste.** D5 and D6 check only the structure the model and the tool's import key rely on. Other values (a header's level, an image's URL, a link's address) reach block and inline tools unchecked, and a tool that fails to render leaves its block in the model with only a logged error. → Tools should treat their data as untrusted, as they must for saved documents and collaborators already. `inline-link` doesn't yet, so [#217](https://github.com/editor-js/document-model/issues/217) has to be fixed before paste ships. Sanitizing pasted data in general belongs with the HTML work (R5 of #137).
- **[R10] Splitting a multi-input block without `canBeSplit` loses its structure.** Pasting blocks into the middle of such a block joins the text of the inputs after the caret into one default block, as Enter does today. → Inherited from `split`; fixing it belongs to `split`, not to paste.
- **[R11] Native inputs now edit natively.** `BlocksUI` stops preventing `beforeinput` in them (D2), which changes typing as well as paste. Their content was never in the model, so nothing changes in saved data. → A test pins that no `BeforeInputUIEvent` is dispatched for them.
- **[R12] Dependencies on open proposals.** → Implementation starts after #208 and #201 (with #211 and #210) are on `main`. Reviewing this proposal doesn't depend on them.
- **[R13] One failing block stops the rest of a paste.** If adding a block throws inside `insertMany`, the blocks after it are not inserted; `apply` logs the error (D10). D5 makes this unlikely, but can't rule it out. → `insertMany` should go on with the remaining blocks. That is a separate bug in core and affects every caller, so it isn't fixed here ([#219](https://github.com/editor-js/document-model/issues/219)).
- **[R14] An empty block of another tool stays.** Pasting blocks into an empty header leaves the header above them. → As in V2; [#218](https://github.com/editor-js/document-model/issues/218).

## Migration Plan

Land #210, #211, #201 and #208, and fix #217, first. The copy format change, the `BlocksUI` change and the paste behaviour ship together. Rollback is reverting the change; no stored data depends on the clipboard format.

## Open Questions

- Should a paste over a `BlockIndex` selection replace the selected block? This design inserts after it. Nothing in the UI produces a `BlockIndex` caret until block selection exists; the paste and copy paths for it are small and are kept for that.
- `caretIndex` keeps old block positions after local block changes until the caret moves. A second paste before the caret update of the first can plan against an index that still resolves but points elsewhere. Is that worth guarding, for example by ignoring a paste while a caret update is pending?
- Should plugins be able to keep their data on paste (an opt-in on the plugin definition)? This design drops all plugin data on paste.
