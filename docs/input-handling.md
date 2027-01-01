# Input Handling

This page is the canonical typing and selection pipeline.

## Block adapter creation

When a block appears, `BlockRenderer` creates a per-block `BlockToolAdapter`.

The block tool registers DOM inputs through that adapter. Inputs are tracked inside adapter internals (`BlockToolAdapter` and `CaretAdapter`) for selection and rendering lookups.


→ [`diagrams/block-adapter-input-flow.mmd`](diagrams/block-adapter-input-flow.mmd)

_Block inserted → `BlockAddedEvent` → `BlockRenderer` creates adapter → tool attaches inputs. Typing then flows through events into model mutation and targeted DOM update._

## BeforeInput delegation

The `contenteditable` blocks holder is owned by `BlocksUI` (`@editorjs/ui`). It intercepts the browser `beforeinput` event, prevents its default, and re-dispatches it as `BeforeInputUIEvent` on the global `EventBus`. `DOMBlockToolAdapter` listens for this event and performs the actual model mutation (`insertText`, `removeText`, etc.).

## Tool-facing keyboard events

The browser targets `keydown` at the blocks holder, so listeners on a tool's own elements never get it. `DOMAdapters` forwards it to the tool of the block holding the selection, as an `editorjs:keydown` DOM event on the input where the selection starts. It bubbles, so a tool can listen on an input or once on its wrapper:

```ts
wrapper.addEventListener('editorjs:keydown', (event) => {
  const { nativeEvent, key, range } = event.detail;

  if (nativeEvent.key === 'Tab' && this.#indent(key, nativeEvent.shiftKey)) {
    event.preventDefault();
  }
});
```

The event is typed once `@editorjs/dom-adapters` is imported. Its `detail` holds:

| Property | Value |
| --- | --- |
| `nativeEvent` | The browser's `KeyboardEvent`. Read modifiers and `repeat` from it. |
| `key` | Data key of the input where the selection starts. `event.target` is that input's element. |
| `range` | Selection offsets in that input; `[n, n]` for a caret. |
| `inputs` | `{ key, range }` of every input of the block the selection touches, in document order. |

A triple-click in Chrome and Safari selects up to the start of the next input. That input isn't listed, and the key is still forwarded when it belongs to the next block. A selection that starts in the middle of an input and ends at the start of the next one does list it, as `[0, 0]`, so a tool can join the two.

In Chrome, a triple-click or Select All can first put an end of the selection outside the inputs, for example when a list marker or a block without inputs comes next. The editor then moves the selection back onto the inputs. A key pressed before that isn't forwarded, so the editor's default runs.

**Cancelling the event claims the key.** The native `keydown` is cancelled too, so on desktop no `beforeinput` follows and the editor's default (a split, a merge, a deletion) doesn't run. The browser's default, such as Tab moving focus, doesn't run either. Tools get the key before plugins, and plugins [skip claimed keys](plugins.md#keyboard-input).

**Cancel only what you handle.** A tool that cancels every key blocks typing in its block, and one that always cancels Tab traps keyboard users in the editor.

A key is not forwarded when:

- **the selection spans blocks**, or an end of it is outside the block's inputs;
- **focus is on another element inside a block**, such as a button or a native input. The selection may still be in a different block, whose tool must not get the key. The check is `nativeEvent.target === nativeEvent.currentTarget`; `isContentEditable` can't be used, because elements inherit it from the holder. The focused element gets the key as usual;
- **it is already claimed**, for example by an open popover;
- **it is a modifier pressed on its own**, or part of an IME composition.

Render buttons and other controls under `contenteditable="false"`. Otherwise Firefox doesn't activate a button on Enter, and splits the block holding the selection instead.

**Limitation:** Android virtual keyboards and IMEs don't report Enter and Backspace reliably through `keydown`, so there the editor's default may run instead of the tool's handling. Forwarding `beforeinput` will cover this.

## Merging blocks

Every block adapter receives each `BeforeInputUIEvent`. The first one to get it decides, before anything changes, which single adapter acts:

- **Backward or forward delete with a collapsed caret** (`deleteContentBackward`, `deleteWordForward`, …): the adapter whose input holds the caret, whatever target range the browser reports.
  - Between two inputs of one block, it only moves the caret to the neighbouring input.
  - At the start of a block's first text input (backward) or the end of its last (forward), it calls `api.blocks.merge({ block })`, with its own block for a backward delete and with the next block for a forward one, then places the caret at the returned junction.
  - If the neighbouring block has no text inputs (`api.blocks.getTextKeys()` returns `[]`), it calls `api.blocks.delete({ block })` for that block instead, and puts the caret back where it was.
  - At the start of the first block or the end of the last one, it does nothing.
- **Any other input type** (formatting types aside): the adapter whose block holds the start of the target range. It converts the range to an `Index` with `CaretAdapter.getIndexForRange()`.
  - A range across blocks is removed with one `api.blocks.merge({ index })`.
  - A range across several inputs of one block is removed input by input, and the block stays.
  - The caret goes to where the range started, and the input type's usual action follows there: typed, pasted or dropped text is inserted, and Enter splits the block and moves the caret to the new block's first text input.
  - A range from the start of an input that only reaches offset 0 of the next input, as a triple-click selects, is treated as ending before that input, so typing over a triple-clicked paragraph doesn't join it with the next block.
- **Moving a selection by dragging** (`deleteByDrag` with `drop` in its payload): the same adapter does the whole move. It inserts the text at the drop point first, then removes the range. Text dropped into the block that a merge removes is inserted after the merge instead, because that block's tool may not export it.
  - `BlocksUI` takes `drop` from the native `drop` event and doesn't pass on the `insertFromDrop` that follows. Once the document has changed, Safari reports a wrong position for that event, and Chrome and Firefox can lose it.
  - A drop inside the dragged range or outside the text inputs changes nothing.

First, last, previous and next inputs are taken from `api.blocks.getTextKeys()`, which reads the model in the order of the block's data. **Tools should save their text inputs in the order they render them.** The model is used instead of the registered DOM inputs, which stay empty until a block finishes rendering.

`BlocksAPI.merge` (in the core `BlockMerger`) joins two blocks:

- **The end block is converted into the start block.** The content picked by its tool's `conversionConfig.export` is appended at the junction, and the end block is removed. A key path keeps inline formatting, a function gives plain text, and without a conversion config the first text input is used. Formatting at the end of the start block doesn't spread over the appended text. What the export doesn't carry is dropped with the block.
- **Empty blocks give way.** If the start block was empty before the merge, it is removed instead, and the end block keeps its tool. The removed block's per-block plugin data goes with it; the surviving block keeps its own.
- **Blocks without text inputs can't be merged.** `merge` throws for them, leaving the document unchanged, and the adapter deletes them instead.
- **The caret stays put.** `merge` uses only synchronous model operations, so every event is dispatched before it returns. `BlockMerger` records the caller's caret by block id first. Afterwards it puts the caret back, unless the caret was inside the joined blocks, in which case it goes to the junction. So a programmatic merge doesn't pull the caret into the merged input.

`BlocksAPI.removeRange` does only the first part of `merge({ index })`: it removes the text in a range and the blocks between its edges, but never joins or removes the edge blocks. Use it to put something else between them, such as pasted blocks. It also accepts a range within one block. The caret stays with the text around it, or goes to the range start when that text was removed.

Undo of a merge as one step relies on the `undo-group-by-task` change: until it lands, undo replays a merge as several steps.

## Caret & selection

`CaretAdapter` listens to browser `selectionchange`, scans attached inputs, and builds an `Index` in document coordinates.

That index is written to the model. `SelectionManager` reads it, resolves fragments/tools, and emits `SelectionChangedCoreEvent`.

On the return path, `CaretAdapter` restores DOM selection from the model index after re-renders, so caret state stays stable.


→ [`diagrams/caret-selection-flow.mmd`](diagrams/caret-selection-flow.mmd)

_Caret moved -> adapter builds `Index` -> model caret update -> tool availability computed -> UI event emitted -> DOM selection restored if needed._

## Inline formatting

When an inline tool is applied, `SelectionManager.applyInlineToolForCurrentSelection()` reads the current caret index, queries the model for existing fragments in the selection range, and calls `model.format()` or `model.unformat()` directly depending on whether the range is already formatted.

The model emits `TextFormattedEvent` / `TextUnformattedEvent`; `FormattingAdapter` listens to these events, re-renders only the affected DOM range, and then caret position is restored from the model index.


→ [`diagrams/inline-formatting-flow.mmd`](diagrams/inline-formatting-flow.mmd)

_Inline tool activation -> model format/unformat -> formatting event -> targeted DOM rerender -> caret restore._
