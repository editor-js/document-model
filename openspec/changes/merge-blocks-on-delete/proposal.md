## Why

Tracks [editor-js/document-model#135](https://github.com/editor-js/document-model/issues/135) — "Blocks merge": implement merging in core and expose it on `BlocksAPI`.

In Editor.js v2 every block was its own contenteditable, and merging was triggered by Backspace at the start of a block or Delete at the end of one. In v3 the whole document is **one contenteditable with cross-block selection**, so merging is also needed whenever a deletion crosses a block boundary:

- Backspace at the start of a block deletes the boundary between it and the previous block.
- Delete at the end of a block deletes the boundary between it and the next block.
- Deleting a selection that spans several blocks deletes everything between two points, boundaries included — so the head of the first block and the tail of the last block must end up joined. The same applies to typing, pasting or pressing Enter over such a selection.

Today none of these join anything. Backspace/Delete at a boundary is a no-op, and a cross-block selection delete is handled independently by every block's `DOMBlockToolAdapter` (edge blocks trim their slice, middle blocks call `blocks.delete`), leaving the two edge blocks apart — there is a `@todo support input merging` at exactly that spot. Several adapters mutating the document for one user action also means no single place owns the outcome.

## What Changes

- **One new API method, `BlocksAPI.merge()`**, backed by a new core `BlockMerger` component, in two forms:
  - **`merge({ block })`** merges `block` into the block **before it**. Only neighbouring blocks can be merged, so one block is enough.
  - **`merge({ index })`** takes a text range that starts in one block and ends in another: the text inside the range is removed, the blocks strictly between are removed, and the end block is merged into the start block at the range start. `merge({ block })` is exactly `merge({ index })` over the empty range from the end of the previous block to the start of `block`.
  - Both return the junction `{ block, key, offset }` — where the two blocks met — so callers can place the caret without re-deriving it.
  - **The caret is kept.** The merge's own text events would otherwise let the DOM adapter drag the caller's caret into the merged input; `merge` restores a caret that was outside the joined blocks (or in the start block before the junction) to the same position, and puts any other caret of that user at the junction.
- **The removal part of `merge({ index })` on its own, `BlocksAPI.removeRange({ index })`**: it removes the text inside the range and the blocks strictly between, but leaves the edge blocks apart and never removes them, even when they end up empty. `merge({ index })` is built on it. Clipboard paste ([#214](https://github.com/editor-js/document-model/pull/214)) needs it to put blocks between the two edges of a selection. It validates like `merge`, also accepts a range within one block, and keeps the caller's caret with the text around it, or puts it at the range start when that text was removed.
- **One read-only helper, `BlocksAPI.getTextKeys({ block })`**, lists a block's text inputs from the model. The DOM adapter needs it to tell a block without text inputs from one that simply has not rendered yet.
- **The end block is always converted into the start block.** The start block survives with its id and tool; the end block's content is appended to it and the end block is removed. There is no separate convert step and no direction: Backspace at the start of B and Delete at the end of A delete the same boundary and give the same result. Blocks of different tools merge in one step, as in v2.
- **The end block's tool decides what is absorbed**, through its existing `conversionConfig.export`:
  - a key path → that text input, **with its inline formatting** (read from the model, no plain-string round trip);
  - a function → its plain-string result;
  - none → its first text input.
  Content the export does not carry is dropped with the block, exactly as `convert` drops it. The content lands in the start block's text input at the junction (its last text input for `{ block }`, the range's start input for `{ index }`).
- **Empty blocks give way.** If the start block was already empty before the merge, it is removed instead and the end block survives with its id and tool — Backspace after an empty line or Delete in an empty line removes that line, as in v2. A start block that only becomes empty because its text was selected stays: typing over a selected paragraph and header leaves a paragraph. If the end block has nothing to absorb, it is simply removed.
- **Plugin data stays with its block.** The surviving block keeps its own per-block plugin data; the removed block's is dropped with it.
- **Blocks without text inputs are unmergeable.** `merge({ block })` throws when either of the two blocks has no text inputs. Backspace right after such a block (an image, a delimiter) or Delete right before it **removes that block** instead, through the existing `blocks.delete({ block: <its id> })`, and the caret stays where it was. In a range, blocks without text inputs lying between the edges are removed like any other block in between.
- **Errors:** `merge` throws, leaving the document unchanged, when the block does not exist or is the first block, when the index is not a text index, does not start and end in different blocks, or has a wrong key, offset or block order, when the end block's tool is not registered, or when either block to be joined has no text inputs. No `canMerge`, no new tool option — `conversionConfig` only refines what is absorbed, it never blocks a merge.
- **Undo grouping is out of scope.** A merge emits several model events, which today's `UndoRedoManager` records as several undo steps. The open `undo-group-by-task` change ([#201](https://github.com/editor-js/document-model/pull/201)) records all events of one browser task as one undo step, which makes a merge — and a merge plus its follow-up insert — a single step without anything in this change. It also fixes undo of block insertion/removal, which currently throws, so undoing a merge depends on it.
- **`DOMBlockToolAdapter` only maps events to calls; the merge rules live in core:**
  - whether a range crosses blocks is decided from its model `Index` (segments in different blocks), not from the `isCrossInputSelection` flag, which is also true inside one formatted input;
  - a range that covers an input from its start and ends at offset 0 of the next block, as a triple-click can produce, doesn't reach into that next block;
  - with a collapsed selection, a delete at a block boundary always uses the boundary rules below, even if the browser reports a target range crossing blocks;
  - delete input type over a cross-block range → the adapter owning the range start calls `merge({ index })` once and puts the caret at the junction;
  - insert types or Enter over a cross-block range → the same, followed by `text.insert` or `blocks.split` at the junction; every other non-formatting type also merges first;
  - a range across several inputs of the **same** block removes the text from each input with `text.remove` and keeps the block. This fixes a bug: today a delete across three or more inputs removes the whole block;
  - Backspace at the start of a block's first input / Delete at the end of its last input → `merge({ block })` with the current / next block when the neighbour has text inputs in the model (`getTextKeys`, not the DOM registry, which is empty until the block renders), `blocks.delete({ block })` of the neighbour when it has none, nothing when there is no neighbour;
  - Backspace/Delete at an edge between two inputs of the same block → caret moves to the neighbouring input (no document change).
  The merge may remove the acting adapter's own block, so every follow-up (caret, insert, split) addresses the block id returned by `merge`. The per-adapter cross-block slicing and the "middle block → `blocks.delete`" path are removed.
- **Left for follow-ups:** word/line deletes at a block boundary also removing the word or line on the other side (they do a plain merge here), and keeping the end block's text fields beyond its `export`.
- **Deliberate deviations from v2:**
  - inline formatting survives a merge between different tools when the second tool's export is a key path;
  - text blocks v2 treated as unmergeable (target without a `merge()` method, or different tools without conversion configs) now merge — v2 only moved the caret;
  - Backspace/Delete next to a block without text inputs removes it instead of moving the caret into it (block selection does not exist yet).

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `core`: new "Block merging" requirement (`BlocksAPI.merge`, both forms, conversion of the end block, empty and unmergeable blocks, junction, caret, `getTextKeys`) and "Range removal" requirement (`BlocksAPI.removeRange`); the "EditorAPI surface" requirement lists every `BlocksAPI` method, `merge`, `removeRange` and `getTextKeys` included. The "Block rendering lifecycle" requirement no longer dispatches `BlockRemovedCoreEvent` for a block that hasn't rendered: deleting before such a block would otherwise remove the next one from the page.
- `sdk`: the "EditorAPI surface" requirement gains the `BlocksAPI.merge`, `removeRange` and `getTextKeys` signatures and the `MergeResult` type.
- `dom-adapters`: the "Block-level DOM binding and input translation" requirement replaces per-adapter cross-block deletion with a single `merge` call, and adds the boundary Backspace/Delete mapping, including removal of neighbours without text inputs. Text events no longer give a caret to a user who is outside the editor, so a programmatic merge doesn't take the focus from another field.
- `ui`: `BlocksUI` passes the drop position and text with `deleteByDrag` and drops the `insertFromDrop` after it, so that moving text by dragging puts it where it was dropped in every browser.

## Impact

- **Code**:
  - `packages/sdk/src/api/BlocksAPI.ts` — `merge`, `removeRange` and `getTextKeys` signatures, `MergeResult` type.
  - `packages/core/src/api/BlocksAPI.ts` — thin wrappers.
  - `packages/core/src/components/BlockMerger.ts` (new) — `merge`, `removeRange`, the internal content-append helper, and keeping the caller's caret.
  - `packages/core/src/components/BlockManager.ts` — `getTextKeys`.
  - `packages/core/src/components/BlockRenderer.ts` — no removal event for a block the UI never got.
  - `packages/dom-adapters/src/BlockToolAdapter/index.ts` (and `CaretAdapter` for range → `Index`) — map events to `merge`; remove per-adapter cross-block slicing.
  - `packages/dom-adapters/src/utils/getAbsoluteRangeOffset.ts` — offsets of a caret anchored on an element.
  - `packages/ui/src/Blocks/Blocks.ts`, and `drop` on `BeforeInputUIEventPayload` in `packages/sdk` — where a dragged selection was dropped.
  - Co-located Jest specs; Playwright e2e in `packages/editorjs/e2e/tests`.
- **APIs**: three additive methods on `BlocksAPI` (`merge`, `removeRange`, read-only `getTextKeys`). No breaking changes, no tool changes required — `Paragraph` and `@editorjs/header` merge without opting in.
- **Depends on**: `undo-group-by-task` ([#201](https://github.com/editor-js/document-model/pull/201)) for merges to undo as one step and for undo of the removed blocks to work at all. #201 builds on [#211](https://github.com/editor-js/document-model/pull/211), which builds on [#210](https://github.com/editor-js/document-model/pull/210).
- **Related open work**: clipboard paste ([#214](https://github.com/editor-js/document-model/pull/214)) calls `merge({ index })` for inline content pasted over a selection across blocks, can call `removeRange({ index })` when the content is blocks, and uses `getTextKeys` for placement; pastes it skips still reach `insertFromPaste`, which this change routes through `merge({ index })`. Keyboard events for tools ([#209](https://github.com/editor-js/document-model/pull/209)) and internal node ids ([#213](https://github.com/editor-js/document-model/pull/213)) land after this change and reuse its DOM `Range` → `Index` method.
- **Model**: no changes to `@editorjs/model`; everything is composed from existing `getBlockTextContent`/`insertText`/`removeText`/`format`/`unformat`/`getFragments`/`removeBlock` operations, so collaboration needs no new OT support.
- **Behaviour users will notice**: deleting, typing, pasting or pressing Enter over a cross-block selection now joins the edge blocks; Backspace/Delete at block boundaries now merge, or remove a neighbouring block that has no text inputs.
- **Docs**: does not supersede any document. `docs/input-handling.md` gains a "Merging blocks" section describing how deletions map to `merge`; its "BeforeInput delegation" section stays accurate.
