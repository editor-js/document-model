## MODIFIED Requirements

### Requirement: Batching rapid local edits
The system SHALL group local operations into undo steps with the shared `UndoStepGrouper` from `@editorjs/sdk`, the same grouper core's `UndoRedoManager` uses, so that both undo managers cut steps the same way. Operations made in one browser task that break the typing rule SHALL form one step, a `BatchedOperation` that may hold operations of any kind. Typing SHALL keep its current batching under the shared typing rule, with a 500 ms debounce before a step is committed. Local operations SHALL still be sent to the OT server as soon as they are made. Local `DataNodeAdded`/`DataNodeRemoved` events SHALL become `Insert`/`Delete` operations on their `DataIndex`; such events without a `userId` SHALL be ignored. The redo stack SHALL be cleared as soon as a change with the local user's `userId` arrives outside the manager's own replay, whether or not it becomes an operation; remote changes and changes without a `userId` SHALL NOT clear it. Undo and redo requested during a model dispatch reach the manager after the task's synchronous code, because core's `DocumentAPI` delays `core:undo`/`core:redo` (core spec); the manager SHALL NOT defer them itself. Both stacks SHALL be cleared, and the grouper reset, on `core:document:replaced`.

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

#### Scenario: Undo of a removed input reaches the server
- **GIVEN** a collaboration server is connected, and a step removed an input
- **WHEN** `undo()` re-creates the input
- **THEN** the re-created input's `Insert` operation is sent to the server with the local user's `userId`, and other clients get the input back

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
The system SHALL maintain local undo/redo stacks (`UndoRedoManager`) and rebase (`transformStacks()`) them against incoming remote operations. Operations of a step that become Neutral SHALL be dropped from the step, and a step SHALL be dropped from the stack only when none of its operations remain.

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

## ADDED Requirements

### Requirement: Transforming data-node inserts and removals
`OperationsTransformer` SHALL transform operations against an `Insert` or `Delete` on a `DataIndex` as adding or removing an input, not as a value: against a `Delete` of a block's key, any operation on that input (text operations on its `TextIndex`, data-node operations on the same key) SHALL become `Neutral`; of two `Insert`s of the same key, the one the server ordered later SHALL become `Neutral`, and an undo or redo operation (which has no revision) counts as later; operations on other keys or blocks SHALL be unchanged. Data-node operations SHALL keep being shifted by block inserts and removals. Keys inside arrays are not shifted by inserts or removals of earlier elements.

#### Scenario: Remote edit in an input this client removed
- **GIVEN** this client removed input `b` of block 0
- **WHEN** a concurrent remote text insert in `b` is transformed against that removal
- **THEN** it becomes `Neutral`, on the server and on every client, and no change is applied to a missing key

#### Scenario: Two clients create the same input
- **GIVEN** two concurrent `Insert`s of key `b` in block 0
- **WHEN** the server orders them
- **THEN** the later one becomes `Neutral`, and every client ends with one input `b`

#### Scenario: Undo of a removal after a remote edit elsewhere
- **GIVEN** this client removed input `b`, and a remote text edit landed in input `a` of the same block
- **WHEN** the undo stack is rebased and `undo()` re-creates `b`
- **THEN** `b` is back, and the remote edit in `a` is kept

Implemented in `src/OperationsTransformer.ts`, validated by its co-located `.spec.ts` and `packages/ot-server/src/DocumentManager.spec.ts`.
