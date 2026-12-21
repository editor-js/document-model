## MODIFIED Requirements

### Requirement: Local undo/redo
The system SHALL provide `UndoRedoManager`, which batches consecutive model events (debounced) into a single undo step, inverts `Added`/`Removed`/`Modified` events on `undo()`, and responds to cancellable `core:undo`/`core:redo` events. Local events SHALL be collected in a buffer that is recorded when a 0 ms task-end timer, scheduled by the first event in the empty buffer, fires, or earlier when `undo()`, `redo()` or `destroy()` is called. A buffer usually holds the events of one browser task, but MAY hold the events of several tasks when the next input task runs before the timer. When every event in the buffer continues the one before it by the shared typing rule (one-character inserts or removals, adjacent, in the same input), the events are batched one by one by that rule, as typing. Otherwise, the open batch is closed and the buffer's events start a new batch together. The buffer, the step rules, the typing rule and both timers SHALL come from the shared `UndoStepGrouper` in `@editorjs/sdk`, which `collaboration-manager` uses as well, so both undo managers cut steps the same way. The manager SHALL record only events it can replay through the model, SHALL skip `DataNodeAdded` events marked as initialization events, SHALL clear its redo stack when any other local change arrives, except the changes it makes itself while replaying an undo or redo, and SHALL clear its history on `core:document:replaced`. Undo and redo requested during a model dispatch reach it after the task's synchronous code ("Undo and redo requested during a model dispatch"); the manager SHALL NOT defer them itself. Events of a step SHALL be recorded in the order the model applied them, including changes that other listeners make while an event is dispatched.

#### Scenario: In-progress batch flushed before undo
- **GIVEN** an undo step is mid-batch when `undo()` is triggered
- **WHEN** the undo is processed
- **THEN** the in-progress batch is flushed first, and the manager ignores model events it triggers itself while replaying the undo

#### Scenario: Cancellable undo/redo events
- **GIVEN** a listener calls `preventDefault()` (or equivalent cancellation) on a `core:undo`/`core:redo` event
- **WHEN** the event is dispatched
- **THEN** the default undo/redo behavior is suppressed

#### Scenario: Several changes in one task are one undo step
- **GIVEN** the local user's action makes several replayable model changes synchronously in one task, for example removing unformatted text, splitting a block and inserting blocks
- **WHEN** the task has ended and `undo()` is called once
- **THEN** every change made in that task is reverted, and the document equals its state before the task

#### Scenario: Redo re-applies the whole task
- **GIVEN** a multi-change task's step has just been undone
- **WHEN** `redo()` is called once
- **THEN** every change of that task is re-applied without errors, and the document equals its state right after the task

#### Scenario: Text longer than one character is its own step
- **GIVEN** the local user typed text, and the open batch is still within the debounce window
- **WHEN** text longer than one character is inserted right after it, for example by pasting plain text, and the user then types more characters
- **THEN** `undo()` reverts the newly typed characters first, then the pasted text, then the earlier typing, because the typing rule only continues a step when both changes are one character long

#### Scenario: Keystrokes that share a buffer are recorded as typing
- **GIVEN** the local user types two characters, and the second keystroke's task runs before the first one's task-end timer, so both events are in one buffer
- **WHEN** the buffer is recorded and `undo()` is called once
- **THEN** both characters are reverted together with the typing before them in the same batch, as if each keystroke had been recorded separately

#### Scenario: A buffer that breaks the text chain is one step
- **GIVEN** a keystroke and an Enter split land in one buffer because the Enter task ran before the keystroke's task-end timer
- **WHEN** the buffer is recorded and `undo()` is called once
- **THEN** the character and the split are reverted together, as one step

#### Scenario: Events that can't be replayed are not recorded
- **GIVEN** the local user changes a block property, which dispatches a `Modified` event on a `PropertyIndex` that the model can't replay
- **WHEN** `undo()` is called once
- **THEN** the step before that change is undone, no empty step is consumed, and the redo stack was cleared when the change was made

#### Scenario: Replacing the document clears history
- **GIVEN** undo and redo steps are recorded, and local events may be buffered or batched
- **WHEN** the document is replaced with `api.blocks.render()` or emptied with `api.blocks.clear()`, which dispatch `core:document:replaced`
- **THEN** both stacks, the open batch and the buffer are cleared and both timers are cancelled, so `undo()` and `redo()` do nothing until new local changes are made

#### Scenario: Formatting is not restored when removed text is re-inserted
- **GIVEN** a formatted run is followed by unformatted text, for example `**Hello**| world`, and Enter is pressed at the caret
- **WHEN** `undo()` is called once
- **THEN** the blocks are merged back, but the re-inserted text joins the formatted run (`**Hello world**`), because `TextRemovedEvent` carries no formatting. This is a known limitation shared with removing text today

#### Scenario: Undoing a formatting change
- **GIVEN** the local user applies or removes an inline format, which dispatches a `TextFormattedEvent` or `TextUnformattedEvent` carrying `{ tool, data }`
- **WHEN** `undo()` and then `redo()` are called
- **THEN** the format is removed and re-applied without errors, because the manager recorded the change as `{ value, previous }`, the shape `modifyData` replays

#### Scenario: Enter in a block with several inputs
- **GIVEN** the caret is in the first of a block's three inputs, and Enter splits the block, removing the second and third inputs from it (last to first)
- **WHEN** `undo()` is called once
- **THEN** the block is restored with all three inputs, their text, and their original order, as one step

#### Scenario: Replaying doesn't clear redo
- **GIVEN** a step has been undone, so the redo stack holds it
- **WHEN** the manager's own replay dispatches model events, including a data node re-created by the replay
- **THEN** the redo stack still holds the step

#### Scenario: A deferred undo's replay is not recorded
- **GIVEN** a local change made during a model dispatch is buffered, and `core:undo` arrives from `DocumentAPI`'s microtask after the dispatch has ended
- **WHEN** the manager handles it
- **THEN** it records the buffer, that change included, as a step and undoes it, and none of the replay's events is recorded as a new change, because they are dispatched at once while the manager is replaying

#### Scenario: Splitting a block with Enter is one undo step
- **GIVEN** the caret is in the middle of a paragraph and the user presses Enter, which splits the block
- **WHEN** `undo()` is called once
- **THEN** the paragraph is restored to its single-block state, with no intermediate step that has only the text removed

#### Scenario: Typing keeps its current batching
- **GIVEN** the local user types several characters, each keystroke in its own task, within the debounce window
- **WHEN** `undo()` is called once
- **THEN** all of those characters are removed together, as before this change

#### Scenario: Earlier typing stays a separate step
- **GIVEN** the local user typed text less than 500 ms before a task that makes several changes, so that text is still in the open batch
- **WHEN** that task ends and `undo()` is later called once
- **THEN** only the task's changes are reverted, and the typed text stays

#### Scenario: Typing after a block-level action starts a new step
- **GIVEN** a task that made several changes and ended with a block change (for example `BlockAdded`) has just finished
- **WHEN** the local user types text within 500 ms and `undo()` is called once
- **THEN** only the typed text is reverted, and the earlier task's changes stay

#### Scenario: Consecutive multi-change tasks are separate steps
- **GIVEN** two tasks run one after the other, each making several changes
- **WHEN** `undo()` is called once
- **THEN** only the second task's changes are reverted

#### Scenario: Undo before the current task has ended
- **GIVEN** local events of the current task are still buffered because the task has not ended
- **WHEN** `undo()` is called
- **THEN** the buffered events are recorded first, following the same buffer rules, and the most recent step is then undone

#### Scenario: Block construction events are not recorded separately
- **GIVEN** a block with text data is added as part of a multi-change task
- **WHEN** that task is undone and then redone
- **THEN** the block is removed and re-added with its data exactly once, with no `DataNodeRemoved` emitted for its inputs, because the `DataNodeAddedEvent`s from building the block are marked as initialization events and are not recorded

#### Scenario: Undoing a block removal keeps redo available
- **GIVEN** a step that removed a block with text data
- **WHEN** that step is undone, the microtasks queued while re-adding the block have run, and `redo()` is called
- **THEN** the block is removed again, because the `DataNodeAddedEvent`s from re-adding the block are marked as initialization events, so they were not recorded as a new step and did not clear the redo stack

#### Scenario: Several plugin-data writes in one task are one undo step
- **GIVEN** the local user's action writes plugin data several times in one task, for example by calling `updatePluginData` for two keys
- **WHEN** the task ends and `undo()` is called once
- **THEN** all of those writes are reverted together, not only the last one

#### Scenario: Undoing and redoing a block change
- **GIVEN** a recorded step contains a `BlockAddedEvent` or `BlockRemovedEvent`, whose `data` is a single serialized block
- **WHEN** the step is undone or redone
- **THEN** the manager calls the model's `insertData`/`removeData` with that block wrapped in a one-item list, as the model expects for a `BlockIndex`, and the block is removed or restored without errors

#### Scenario: Remote events do not join a local task
- **GIVEN** a remote user's event arrives while local events of the current task are buffered
- **WHEN** the manager handles it
- **THEN** the event is ignored, as for any remote event, and the local task's grouping is unaffected

#### Scenario: Changes made synchronously by a model listener join the task
- **GIVEN** a `Changed` listener on the model, such as the `onModelUpdate` callback, reacts to a local event by changing the model as the local user, synchronously during dispatch
- **WHEN** the task ends and `undo()` is called once
- **THEN** the user's changes and the listener's changes are reverted together, as one step

#### Scenario: Listener changes are undone in reverse of the order they were applied
- **GIVEN** `onModelUpdate` reacts to a local text insert by synchronously inserting text earlier in the same input, which shifts the offsets of the user's text
- **WHEN** `undo()` is called once
- **THEN** the listener's insert is reverted first and the user's insert second, each at the offsets where it was applied, and the document equals its state before the user's change

#### Scenario: Changes made by a model listener in a microtask join the task
- **GIVEN** a `Changed` listener reacts to a local event by changing the model as the local user in a microtask (for example after `await`)
- **WHEN** the task ends and `undo()` is called once
- **THEN** the listener's changes are reverted in the same step as the user's changes, because microtasks run before the task-end timer

#### Scenario: Changes made by a model listener in a later task are a separate step
- **GIVEN** a `Changed` listener reacts to a local event by changing the model as the local user in a later task that runs after the task-end timer has fired
- **WHEN** `undo()` is called once
- **THEN** only the listener's changes are reverted, and the user's changes stay as the previous step

#### Scenario: The debounce is paused while events are buffered
- **GIVEN** a typing batch is open and its debounce timer would expire before the next keystroke's task-end timer fires
- **WHEN** that keystroke's event arrives, and its task-end timer fires
- **THEN** the debounce was cancelled when the event was buffered, the keystroke joins the typing batch, and the debounce starts again from that point

#### Scenario: The debounce window restarts when a task is recorded
- **GIVEN** a task's events have just been added to the open batch
- **WHEN** less than 500 ms pass without another local task
- **THEN** the batch stays open, and it is recorded as a step 500 ms after the last task that added to it, not 500 ms after the batch's first event

#### Scenario: Undo with both timers pending
- **GIVEN** local events of the current task are buffered and the open batch's debounce timer is pending
- **WHEN** `undo()` is called
- **THEN** the buffered events are recorded first, then the open batch is closed and undone, and neither timer records anything when it would have fired

#### Scenario: Destroy cancels pending timers
- **GIVEN** a task-end timer or a debounce timer is pending
- **WHEN** `destroy()` is called
- **THEN** both timers are cleared, and no step is recorded afterwards

Implemented in `src/components/UndoRedoManager.ts` (on top of `UndoStepGrouper` from `@editorjs/sdk`) and the `core:document:replaced` dispatch in `src/components/BlockManager.ts`, validated by its co-located `.spec.ts` and an integration test through `Core`.

### Requirement: Local undo of data node and value changes
The system SHALL record local `DataNodeAddedEvent`, `DataNodeRemovedEvent` and `ValueModifiedEvent`s in `UndoRedoManager` and undo them by removing the node, re-inserting the recorded subtree, or restoring the previous value. It SHALL ignore `DataNodeAddedEvent`s marked as initialization events.

#### Scenario: Undoing a value change without collaboration
- **GIVEN** collaboration is not enabled and the local user toggles `items.0.checked` from `false` to `true`
- **WHEN** `undo()` is called
- **THEN** `items.0.checked` is `false` again

#### Scenario: Initialization events are not recorded
- **GIVEN** collaboration is not enabled
- **WHEN** the local user inserts a block with data
- **THEN** the recorded undo step contains the `BlockAddedEvent` only, not the block's initialization `DataNodeAddedEvent`s

#### Scenario: Inputs a tool creates while its block is added are not recorded
- **GIVEN** collaboration is not enabled, and Enter at the end of a paragraph adds a block with `data: {}`, whose tool creates the `text` input in its constructor
- **WHEN** `undo()` and then `redo()` are called
- **THEN** undo removes the whole block, and redo adds it back with one `text` input, with no `DataNodeRemovedEvent` for `text`

#### Scenario: Inputs a tool creates for a remote block are not recorded
- **GIVEN** core's `UndoRedoManager` handles undo, and its redo stack holds a step
- **WHEN** a block without its `text` key is added by a remote user, and its tool creates `text` in its constructor as the local user
- **THEN** no undo step is recorded for it, and the redo stack still holds the step

#### Scenario: Inputs a tool creates for a loaded block are not recorded
- **GIVEN** core's `UndoRedoManager` handles undo, and its undo and redo stacks hold steps
- **WHEN** a document whose block lacks its `text` key is loaded with `api.blocks.render()`, and the block's tool creates `text` in its constructor as the local user
- **THEN** both stacks are empty, because `render()` dispatches `core:document:replaced` ("Local undo/redo"), and no undo step is recorded for the input afterwards

Implemented in `src/components/UndoRedoManager.ts`, validated by its co-located `.spec.ts` and an integration test through `Core`.

## ADDED Requirements

### Requirement: Undo and redo requested during a model dispatch
Core's `DocumentAPI.undo()` and `redo()` SHALL dispatch `core:undo`/`core:redo` at once when `EditorJSModel.isDispatching` is false, and otherwise in a microtask (`queueMicrotask`), so that an undo or redo requested from a model listener runs after the synchronous code of the current task, once every listener has received every change of the action. A request deferred this way SHALL be dropped, not dispatched, when the document is replaced (`core:document:replaced`) or core is destroyed after the request and before its microtask runs.

#### Scenario: Undo outside a dispatch is synchronous
- **GIVEN** no model event is being dispatched
- **WHEN** `api.document.undo()` is called and the caller then inserts a block
- **THEN** the undo has been applied before `undo()` returns, and the inserted block is not reverted by it

#### Scenario: Undo requested from a listener during Enter
- **GIVEN** `onModelUpdate` calls `api.document.undo()` when it receives the `TextRemoved` event of an Enter split
- **WHEN** the task's synchronous code has finished
- **THEN** the undo runs once and reverts the whole split, the text removal and the added block, as one step, and no event of the split or of the replay is recorded as a new step

#### Scenario: Several requests from listeners
- **GIVEN** listeners call `api.document.undo()` twice while events are being dispatched
- **WHEN** the task's synchronous code has finished
- **THEN** the two undos run in the order they were requested, each reverting one step

#### Scenario: A deferred undo after the document is replaced
- **GIVEN** a listener calls `api.document.undo()` during a dispatch, and then, in the same task, `render()` or `clear()` replaces the document and a change is made to the new one
- **WHEN** the microtask runs
- **THEN** `core:undo` is not dispatched, so the change to the new document is kept and stays undoable; an undo requested after the replacement runs as usual

#### Scenario: A deferred undo after destroy
- **GIVEN** a listener calls `api.document.undo()` during a dispatch, and core is destroyed in the same task
- **WHEN** the microtask runs
- **THEN** `core:undo` is not dispatched

Implemented in `src/api/DocumentAPI/DocumentAPI.ts` and `Core.destroy()` in `src/index.ts`, validated by its co-located `.spec.ts` and an integration test through `Core`.

### Requirement: A block removed before its queued BlockAdded is rendered
`BlockRenderer` SHALL skip a `BlockAddedEvent` whose block the model no longer holds, looked up by the block's id: it SHALL NOT build the block's tool or dispatch `BlockAddedCoreEvent`. When the matching `BlockRemovedEvent` arrives for a block it skipped, it SHALL NOT dispatch `BlockRemovedCoreEvent`. This happens when listeners add a block and remove it again while one model event is dispatched, because both events are queued (model spec, "Changed events in the order changes were applied").

#### Scenario: A listener adds and removes a block in one dispatch
- **GIVEN** while a local change is dispatched, one `Changed` listener inserts block *X* with a Paragraph tool and another listener then removes *X*
- **WHEN** the queued `BlockAddedEvent` and `BlockRemovedEvent` of *X* are dispatched
- **THEN** no tool is built for *X* and nothing is thrown, no `BlockAddedCoreEvent` or `BlockRemovedCoreEvent` is dispatched for *X*, and every other block's element stays in the UI

Implemented in `src/components/BlockRenderer.ts`, validated by its co-located `.spec.ts` and an integration test through `Core`.

### Requirement: Splitting a block removes later inputs from last to first
`BlocksManager.splitBlock` SHALL remove the inputs after the split input in reverse order, so that undoing the split re-creates them in their original order.

#### Scenario: Three inputs
- **GIVEN** a block with inputs `a`, `b` and `c`, and the caret in `a`
- **WHEN** the block is split
- **THEN** the model receives the removal of `c` before the removal of `b`

Implemented in `src/components/BlockManager.ts`, validated by its co-located `.spec.ts`.
