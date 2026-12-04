## Why

Core's `UndoRedoManager` only merges consecutive text inserts or removals in the same input (within a 500 ms debounce window) into one undo step. Any action that makes several different model changes becomes several undo steps:

- **Enter in the middle of a paragraph** is two steps today. `BlockManager.splitBlock` emits `TextRemoved` and then `BlockAdded`, and `#canAddToBatch` rejects that pair.
- **The upcoming paste** (`clipboard-paste-plain-and-editorjs`) removes the selected text, splits the block and inserts blocks. That would be three or more steps.

From the user's point of view, each of these is a single action. They all have one thing in common: the model changes happen synchronously while the browser handles one input event. Grouping changes by browser task fixes all of them in core, without asking tools or plugins to mark their changes. It adds no public API, no new event fields, and no changes to the model.

Grouping also exposes an ordering bug: Core subscribes the integrator's `onModelUpdate` callback to the model before it creates `UndoRedoManager`. A change made synchronously from `onModelUpdate` is therefore recorded before the user's change that caused it, and undo reverts them in the wrong order.

## What Changes

- **Group by task.** `UndoRedoManager` buffers the local model events of the current browser task and decides how to record them when the task ends. The task end is detected with `setTimeout(0)`, scheduled when the first event of the task arrives; microtasks, such as `BlockNode`'s deferred `DataNodeAddedEvent`s, run before it.
  - **Events that only continue typing** (e.g. a keystroke, or two keystrokes whose tasks ran before the timer): recorded exactly as today, one by one. Each merges into the open step if the existing text-continuation rule allows, otherwise it starts a new step. Typing behaviour does not change.
  - **Events that break the text chain** (e.g. Enter split, paste, block conversion): the open step is closed, and the buffered events start a new step together. Typing before the action therefore stays a separate step. Typing after a block-level action starts its own step, because the text rule never continues a block event.
- **`undo()` and `redo()` record the buffer first.** Before acting, they record any events still buffered for the current task, in the same way they already flush the open debounce batch.
- **`destroy()`** also cancels the pending task-end timer and drops the buffered events.
- **The debounce pauses while events are buffered**, so an overdue debounce timer can't split typing.
- **Only replayable events are recorded.** `Modified` events the model can't replay (`api.blocks.updateValue`, property changes) no longer produce empty undo steps. They still clear the redo stack.
- **Replacing the document resets history.** `api.blocks.render()` and `api.blocks.clear()` clear both stacks. Without this, the block-undo fix below would let a stale step insert a block from the previous document.
- **Fix: undo and redo of block changes.** `BlockAddedEvent` and `BlockRemovedEvent` carry a single serialized block, but `EditorJSModel.insertData`/`removeData` expect a list of blocks for a `BlockIndex`. Re-applying any block event therefore throws (`data.forEach is not a function`), so undo can't revert a block insert or removal today. `UndoRedoManager` wraps the block in a one-item list when it re-applies it. Without this fix, grouping Enter into one step would only make it fail in one step.
- **Behaviour change (not an API break):** actions that make several model changes in one task, which undo in several steps today, now undo in one. That is the intended effect.
- **Model listeners.** `UndoRedoManager` becomes the model's first `Changed` listener: Core creates it in its constructor, before it subscribes `onModelUpdate`. Its `core:undo`/`core:redo` listeners are still registered after plugins. Changes that `onModelUpdate` or another listener makes synchronously or in a microtask then join the user's step in the order the model applied them. Changes made in a later task are a separate step. Listeners that react to an undo or redo are a known limitation that this change doesn't fix (`design.md`, D6 and R6).
- **Plugin data.** Several `updatePluginData` writes in one task become one undo step, like any other multi-change task.
- **Unchanged:** remote events are still ignored, events produced while undo/redo replays are still ignored, and the 500 ms debounce for typing stays.

## Capabilities

### New Capabilities
<!-- none -->

### Modified Capabilities
- `core`: the "Local undo/redo" requirement now groups the local changes collected between two task-end timer callbacks into one undo step, records only replayable events, and resets history when the document is replaced. The new scenarios cover Enter, multi-change tasks around typing, undo while events are still buffered, changes made by other model listeners, and how the task timer and the debounce interact.
- `core`: the "Core composition root" requirement's "Initialization order" scenario changes: `UndoRedoManager` is created in the constructor, and only its `core:undo`/`core:redo` subscription waits for `initialize()`. New scenarios cover the model-listener order and `destroy()` before `initialize()` has finished.

## Impact

- **Code:** `packages/core/src/components/UndoRedoManager.ts` and its `.spec.ts`, plus integration tests with a real model and `BlocksManager`. In `packages/core/src/index.ts`, the manager is created in the constructor instead of in `initialize()`, and `destroy()` releases it even before `initialize()` has finished. `BlocksManager.render()` and `clear()` reset its history. Existing tests that make several changes in one task and expect separate steps, including the plugin-data integration tests, now end the task between changes. No other package changes, and no public API changes.
- **Collaboration:** `collaboration-manager` keeps its own undo manager, which takes over `core:undo`/`core:redo` when it is registered. That manager is not changed here, so multi-change actions still undo in several steps when collaboration is enabled. It can adopt the same per-task rule later, without any new event fields.
- **Not covered:** asynchronous actions, such as a file paste that waits for an upload, which span several tasks and cannot be grouped this way. If they ever need to be one step, an explicit `api.document.group(fn)` can be added then (see `design.md`, "Alternatives").
- **Known limitations:** formatting isn't restored when removed text is re-inserted, because `TextRemovedEvent` carries only a string (same as today). `updateValue` and property changes aren't undoable. Both are listed in `design.md` (R7, R8).
- **Docs:** `docs/diagrams/undo-redo-flow.mmd` (core grouping by task), `docs/collaboration.md` (note that collaboration undo does not group by task yet). Nothing in `docs/` is superseded.
- **Follow-up:** `clipboard-paste-plain-and-editorjs` relies on this behaviour for "a paste is one undo step". It needs no API from this change.
- **Follow-ups:** fragments on `TextRemovedEvent` so undo restores formatting; `DataIndex`/`PropertyIndex` support in `EditorDocument.modifyData`.
