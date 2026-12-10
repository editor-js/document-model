## Why

Both undo managers only merge consecutive text inserts or removals in the same input (within a 500 ms debounce window) into one undo step: core's `UndoRedoManager`, and `collaboration-manager`'s own undo. Any action that makes several different model changes becomes several undo steps:

- **Enter in the middle of a paragraph** is two steps today. `BlockManager.splitBlock` emits `TextRemoved`, a `DataNodeRemoved` for each later input of a block with several inputs, and then `BlockAdded`, and neither manager's typing rule accepts that sequence.
- **The upcoming paste** (`clipboard-paste-plain-and-editorjs`) removes the selected text, splits the block and inserts blocks. That would be three or more steps.

From the user's point of view, each of these is a single action. They all have one thing in common: the model changes happen synchronously while the browser handles one input event. Grouping changes by browser task fixes all of them without asking tools or plugins to mark their changes.

**Both managers have to change, in the same way.** The default `@editorjs/editorjs` bundle always registers `CollaborationManager`, which cancels `core:undo`/`core:redo` with or without a collaboration server, so in the default editor core's manager never handles undo. Collaboration may later leave the default bundle, and core's manager would then take over. Users must not notice that switch, so both managers share one implementation of the step rules.

Grouping also exposes an ordering bug: a change that a model listener, such as the integrator's `onModelUpdate`, makes while an event is being dispatched reaches the listeners after it before the event that caused it. Both managers are subscribed after `onModelUpdate`, so they record such changes in the reverse order, and undo reverts them in the wrong order.

## What Changes

- **Shared step grouping.** A new `UndoStepGrouper<T>` in `@editorjs/sdk` owns the buffer, the step rules, the typing rule and both timers. Core's `UndoRedoManager` uses it with model events, and `CollaborationManager` uses it with OT `Operation`s. Each manager keeps its own storage and replay.
- **Group by task.** The grouper buffers local changes and decides how to record them when a 0 ms task-end timer fires, scheduled by the first change in an empty buffer; microtasks, such as `BlockNode`'s deferred `DataNodeAddedEvent`s, run before it.
  - **Changes that only continue typing** (e.g. a keystroke, or two keystrokes whose tasks ran before the timer): recorded one by one, as today. Each joins the open step if the typing rule allows, otherwise it starts a new step.
  - **Changes that break the typing chain** (e.g. Enter split, paste, block conversion): the open step is closed, and the buffered changes start a new step together. Typing before the action therefore stays a separate step. Typing after a block-level action starts its own step.
- **One typing rule.** A text change continues the previous one when both are inserts or both removals in the same input, **both** are one character long (one Unicode code point), and the new one is adjacent. Pasted text is therefore its own step, before and after typing, in both managers. For core that is new; text committed in one go by an input method is also its own step (a known limitation).
- **`undo()`, `redo()` and, in collaboration, a remote operation record the buffer first,** then close the open step. `destroy()` cancels both timers and drops the buffer.
- **The debounce pauses while changes are buffered**, so an overdue debounce timer can't split typing.
- **Only replayable changes are recorded.** Core no longer records `Modified` events the model can't replay (property changes), so they don't produce empty undo steps. `api.blocks.updateValue` is replayable once #211 lands, so it is recorded. Both managers clear the redo stack as soon as any local change arrives, except their own replay.
- **Fix: undo of formatting in core.** Core records `TextFormatted`/`TextUnformatted` events as `{ value, previous }`, the shape `modifyData` replays. Today undoing a format throws and loses the step.
- **Builds on `add-data-node-operations` (#211).** #211 makes data-node and value changes undoable and collaborative: attributed `DataNodeAdded` outside block construction, an `isInitialization` marker on construction events and on inputs tools create while their block is added, which both managers skip, data-node and value operations with their OT rules, and stacks rebased newest entry first. This change groups those operations like any other and doesn't specify them again.
- **Inputs that tools register while a block is added stay unrecorded.** #211 marks them as initialization when they are produced; the event queue keeps the marker, so they reach both managers after `BlockAdded` and are skipped.
- **Input order survives undo.** `splitBlock` removes the inputs after the split from last to first, so undo re-creates them in their original order.
- **Replacing the document resets history.** `api.blocks.render()` and `api.blocks.clear()` dispatch a new `core:document:replaced` event, and both managers clear their stacks on it. For collaboration this includes the document the `OTClient` renders on connect. Without it, the block-undo fix below would let a stale step insert a block from the previous document.
- **Fix: undo and redo of block changes in core.** `BlockAddedEvent` and `BlockRemovedEvent` carry a single serialized block, but `EditorJSModel.insertData`/`removeData` expect a list of blocks for a `BlockIndex`, so re-applying any block event throws (`data.forEach is not a function`). Core's manager wraps the block in a one-item list. Collaboration already does.
- **Model events in the order changes were applied.** When a change is made while a `Changed` event is being dispatched, `EditorJSModel` applies it at once but dispatches its event after the current dispatch has reached every listener. Both managers then record listener changes in the right order, whatever order the listeners were registered in, and collaboration sends them to the server in that order too. Caret events go through the same queue.
- **Events of removed blocks are dropped.** `EditorDocument` no longer bubbles events from a block that has been removed, such as the construction microtask of a block that an undo removed in the same task; today they arrive with `blockIndex` `-1`.
- **Undo requested from a model listener waits for the action to finish.** If it ran at once, the managers after that listener wouldn't have the current change yet, and the replay's events would be queued until after replay mode. So core's `DocumentAPI.undo()`/`redo()` dispatch `core:undo`/`core:redo` in a microtask while the model is dispatching (a new read-only `EditorJSModel.isDispatching`), after the action's synchronous code has finished. Outside a dispatch they stay synchronous. Neither manager needs code for it, and the plugin API is unchanged.
- **Collaboration steps of several operations.** A `BatchedOperation` may now hold operations of any kind. When a remote operation cancels some of a step's operations, the rest of the step stays on the stack. Rebasing is promised only for remote edits outside the text a step moved.
- **Behaviour change (not an API break):** actions that make several model changes in one task, which undo in several steps today, now undo in one, in both managers. Several `updatePluginData` writes in one task become one step. That is the intended effect.
- **Unchanged:** core still ignores remote events, both managers still ignore the changes they make while replaying an undo or redo, the 500 ms debounce stays, and the default bundle keeps registering `CollaborationManager`.

## Capabilities

### New Capabilities
<!-- none -->

### Modified Capabilities
- `core`: the "Local undo/redo" requirement now groups the local changes collected between two task-end timer callbacks into one undo step through the shared grouper, records only replayable events, and resets history on `core:document:replaced`. The new scenarios cover Enter, multi-change tasks around typing, undo while events are still buffered, changes made by other model listeners, the typing rule, and how the task timer and the debounce interact. New requirements cover undo and redo requested during a model dispatch (`DocumentAPI`) and `splitBlock` removing later inputs from last to first.
- `collaboration-manager`: "Batching rapid local edits" now uses the shared grouper and allows steps of several operations; "Remote operations transform the in-progress local batch" records buffered operations first; "Undo/redo stack rebasing against remote edits" keeps a step while any of its operations remains.
- `sdk`: new requirements for `UndoStepGrouper` and the `core:document:replaced` event.
- `plugin-block-data`: "Plugin data API" no longer says a call that writes several keys is several undo steps; each key is still its own modification, but modifications made in one task are one step. "Plugin data changes are undoable" states that plugin data changes are grouped by the same rules.
- `model`: new requirements that `Changed` and caret events are dispatched in the order the changes were applied, with a read-only `isDispatching` getter, and that events of removed blocks are not dispatched.

## Impact

- **Code:**
  - `@editorjs/sdk`: `UndoStepGrouper` and `DocumentReplacedCoreEvent`.
  - `@editorjs/model`: the event queue (with caret events, keeping the `isInitialization` marker #211 sets) and `isDispatching` in `EditorJSModel`, and the guard for events of removed blocks in `EditorDocument`.
  - `@editorjs/core`: `UndoRedoManager` on top of the grouper, with formatting recorded in a replayable shape, `DocumentAPI.undo()`/`redo()` run in a microtask during a model dispatch, the input removal order in `splitBlock`, and the `core:document:replaced` dispatch in `BlocksManager.render()`/`clear()`.
  - `@editorjs/collaboration-manager`: `CollaborationManager` on top of the grouper, with redo clearing on any local change (initialization events excepted), `BatchedOperation.canAdd` replaced by the shared typing rule, and stack rebasing that keeps partly cancelled steps.
  - Tests: unit tests per package, integration tests with a real model, shared scenarios run against both managers, and OT tests for Enter and paste steps against remote edits. Existing tests that make several changes in one task and expect separate steps, including core's plugin-data integration tests, now end the task between changes.
- **Public API:** additive only: the `core:document:replaced` event and the `UndoStepGrouper` export. `EditorJSModel` gets a read-only `isDispatching` getter, used by core. The plugin `DocumentAPI` is unchanged.
- **Dependencies:** lands after `add-data-node-operations` (#211), which is stacked on `fix-ot-client-convergence` (#210), and is archived after it: the spec deltas here are written against the specs as #211 leaves them.
- **Not covered:** asynchronous actions, such as a file paste that waits for an upload, which span several tasks and cannot be grouped this way. If they ever need to be one step, an explicit `api.document.group(fn)` can be added then (see `design.md`, "Alternatives").
- **Known limitations:** formatting isn't restored when removed text is re-inserted, because `TextRemovedEvent` carries only a string (same as today). Property changes aren't undoable. In collaboration, a remote edit inside text that a step moved to a new block is lost on undo. Text committed in one go, including input-method commits, is its own step. Undoing an unformat brings the format back without its data (a link without its href). An undo requested from a model listener runs in a microtask, so a listener change queued after it becomes a new step. All are listed in `design.md` (R7, R8, R9, R11, R12, R14). A plugin that adds an input to a new block from its own `BlockAdded` listener has it treated as initialization (R2).
- **Docs:** `docs/diagrams/undo-redo-flow.mmd` and `docs/collaboration.md` describe the shared grouping in both managers. Nothing in `docs/` is superseded.
- **Follow-up:** `clipboard-paste-plain-and-editorjs` relies on this behaviour for "a paste is one undo step", in the default editor as well. It needs no API from this change.
- **Follow-ups:** fragments on `TextRemovedEvent` so undo restores formatting; `PropertyIndex` support in `EditorDocument.modifyData`; transforming block operations' payloads against remote text edits in collaboration; the removed format's data on `TextUnformattedEvent`.
