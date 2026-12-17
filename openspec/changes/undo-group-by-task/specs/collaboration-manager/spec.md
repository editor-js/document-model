## MODIFIED Requirements

### Requirement: Batching rapid local edits
The system SHALL group local operations into undo steps with the shared `UndoStepGrouper` from `@editorjs/sdk`, the same grouper core's `UndoRedoManager` uses, so that both undo managers cut steps the same way. Operations buffered together (usually those of one browser task) that break the typing rule SHALL form one step, by the same rules as core ("Local undo/redo"), a `BatchedOperation` that may hold operations of any kind. Typing SHALL keep its current batching under the shared typing rule, with a 500 ms debounce before a step is committed. Local operations SHALL still be sent to the OT server as soon as they are made. Data-node and value operations, which `add-data-node-operations` introduces, SHALL be grouped like any other operation. `DataNodeAdded` events marked as initialization events SHALL be ignored: they SHALL NOT be buffered or sent, and SHALL NOT clear the redo stack. The redo stack SHALL be cleared as soon as a change with the local user's `userId` arrives outside the manager's own replay, whether or not it becomes an operation; remote changes and changes without a `userId` SHALL NOT clear it. Changes that don't become operations, such as property changes, SHALL be ignored after that check, without logging an error. Undo and redo requested during a model dispatch reach the manager after the task's synchronous code, because core's `DocumentAPI` delays `core:undo`/`core:redo` (core spec); the manager SHALL NOT defer them itself. Both stacks SHALL be cleared, and the grouper reset, on `core:document:replaced`.

#### Scenario: Debounced batching
- **GIVEN** a user types several characters in quick succession
- **WHEN** less than 500ms elapses between keystrokes
- **THEN** no `put` call is made to the undo/redo manager until 500ms of inactivity elapses, after which a single `BatchedOperation` covering all the characters is committed

#### Scenario: Undoing a batch
- **GIVEN** a committed `BatchedOperation` covering several consecutive inserts
- **WHEN** `undo()` is called
- **THEN** the entire batch is reverted at once, not character by character

#### Scenario: Splitting a block with Enter is one undo step
- **GIVEN** the caret is in the middle of a paragraph and the user presses Enter, which removes the text after the caret and inserts a block with it
- **WHEN** `undo()` is called once
- **THEN** both operations are reverted together, in reverse order, and the paragraph is restored to its single-block state

#### Scenario: Enter in a block with several inputs
- **GIVEN** Enter splits a block with two inputs, removing the second input from it
- **WHEN** `undo()` is called once
- **THEN** the block is restored with both inputs and their text, because the removed input was recorded as a `Delete` operation on its `DataIndex`

#### Scenario: Enter at the end of a paragraph is a step of the block insert only
- **GIVEN** a collaboration server is connected, and Enter at the end of a paragraph adds a block without its `text` key, whose tool creates `text` in its constructor
- **WHEN** the task ends, and the local user later calls `undo()` and `redo()`
- **THEN** the Enter step holds only the block insert, because the `text` input reaches the grouper marked as initialization and is skipped, and redo sends only the block insert

#### Scenario: Any local change clears redo, replay doesn't
- **GIVEN** a step has been undone, so the redo stack holds it
- **WHEN** the manager's own replay dispatches model events, and then the user changes a value with `api.blocks.updateValue`
- **THEN** the replay leaves the redo stack as it is, and the value change empties it

#### Scenario: Same steps as core
- **GIVEN** the same sequence of local changes and timer firings is applied to an editor using core's `UndoRedoManager` and to one using `CollaborationManager`, with no remote operations
- **WHEN** `undo()` is called the same number of times on both
- **THEN** both documents are in the same state after each call

#### Scenario: Operations are sent before the step is decided
- **GIVEN** a collaboration server is connected
- **WHEN** a local operation is made in a task that hasn't ended
- **THEN** the operation is sent to the server at once, before the grouper records it into a step

#### Scenario: Replacing the document clears history
- **GIVEN** undo and redo steps are recorded
- **WHEN** `core:document:replaced` is dispatched, for example because the `OTClient` rendered the server's document on connect
- **THEN** both stacks are empty, and the grouper has no buffered operations and no open step

Implemented in `src/BatchedOperation.ts`, `src/CollaborationManager.ts` (on top of `UndoStepGrouper` from `@editorjs/sdk`), validated by `src/BatchedOperation.spec.ts`, `src/CollaborationManager.spec.ts`.

### Requirement: Remote operations transform the in-progress local batch
The system SHALL transform an open (not-yet-committed) local batch against any remote operation that arrives while it is open, rather than ignoring the remote change until the batch closes. Before it does, it SHALL record the local operations still buffered for the current task, because they were applied before the remote operation.

#### Scenario: Remote insert merges into an open local batch
- **GIVEN** a local insert of "test" at index [0,4] is still open (not yet debounced/committed)
- **WHEN** a remote insert of "hello" at index [0,5] arrives
- **THEN** the local batch is transformed so the resulting text is "hellotest"

#### Scenario: Conflicting remote delete clears the local batch
- **GIVEN** an open local batch
- **WHEN** a remote delete operation overlaps the batch's effective range such that it cannot be transformed
- **THEN** the batch is reduced to Neutral and discarded, leaving nothing for undo to revert

#### Scenario: Buffered local operations are recorded before a remote operation
- **GIVEN** local operations of the current task are buffered because the task hasn't ended
- **WHEN** a remote operation arrives
- **THEN** the buffered operations are recorded into a step and transformed against the remote operation together with the rest of the stack, and none of them is lost

### Requirement: Undo/redo stack rebasing against remote edits
The system SHALL maintain local undo/redo stacks (`UndoRedoManager`) and rebase (`transformStacks()`) them against incoming remote operations. Each entry SHALL be rebased in the document it was recorded in: each stack is processed from the newest entry to the oldest, and the remote operation is carried back past each entry, by transforming it against the entry's inverse with `againstIsLater: true`, before the next older entry is rebased against it. Once the carried operation becomes Neutral, older entries SHALL be left unchanged. The operations inside a step SHALL be rebased the same way, in the order they apply. Operations of a step that become Neutral SHALL be dropped from the step, and a step SHALL be dropped from the stack only when none of its operations remain.

#### Scenario: Undo scope depends on overlap with remote edits
- **GIVEN** a local edit "world" was typed and debounced (committed to the undo stack)
- **WHEN** a remote insert of "hello" at index 0 arrives before the local user calls `undo()`
- **THEN** `undo()` removes only "world", leaving "hello" — because the stacks were rebased against the remote operation before the undo was applied

#### Scenario: Undo scope narrows when a remote edit lands inside a char-by-char batch
- **GIVEN** a local batch built from individual character inserts
- **WHEN** a remote insert lands inside that batch's range
- **THEN** only the portion of the batch not affected by the remote insert is undone

#### Scenario: Undo scope covers the whole insert when unbatched
- **GIVEN** a single (non-batched) local insert operation
- **WHEN** a remote insert lands inside its range
- **THEN** the entire local insert is undone as one unit

#### Scenario: Older entries are rebased in their own document
- **GIVEN** the local user typed `a` into an empty paragraph, then typed `b` at position 0 as a separate undo step, giving `ba`
- **WHEN** a remote insert of `R` at position 1 arrives, giving `bRa`, and `undo()` is called twice
- **THEN** the first undo removes `b` and the second removes `a`, leaving `R`

#### Scenario: Redo after a remote edit
- **GIVEN** the two undos of the previous scenario, leaving `R`
- **WHEN** a remote insert of `S` at position 1 arrives, giving `RS`, and `redo()` is called twice
- **THEN** the text is `bRSa`

#### Scenario: A step survives when only its first operation is cancelled
- **GIVEN** a committed step from an Enter split: a text removal in block 0, then a block insert at 1
- **WHEN** a remote operation makes the text removal Neutral but leaves the block insert valid
- **THEN** the step stays on the stack with only the block insert, and `undo()` removes that block

#### Scenario: An Enter step is rebased against remote edits outside the moved text
- **GIVEN** a committed Enter step
- **WHEN** a remote insert or removal lands in the text left in block 0, or a remote block insert or removal lands before block 0, and `undo()` is called
- **THEN** the paragraph is merged back with the remote change kept, at the right offsets

#### Scenario: A remote edit inside the moved text is lost on undo
- **GIVEN** a committed Enter step
- **WHEN** a remote insert lands in the text moved to block 1, and `undo()` is called
- **THEN** block 1 is removed with the remote insert and the text recorded before it is put back into block 0. This is a known limitation: block operations aren't transformed against text operations

Implemented in `src/UndoRedoManager.ts`, `src/BatchedOperation.ts`, validated by `src/UndoRedoManager.spec.ts`, `src/BatchedOperation.spec.ts`.
