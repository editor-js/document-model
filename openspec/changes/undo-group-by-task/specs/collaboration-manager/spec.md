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
The system SHALL flush the grouper when a remote operation arrives: record the local operations still buffered for the current task, close the open step, and then rebase the undo/redo stacks (which then include that step) against the remote operation, rather than ignoring the remote change until the step closes. A step SHALL NOT be transformed while it is open. Because the flush closes the open step, local typing that continues after a remote operation starts a new step, even when the remote operation is in another input; this is a known limitation (design R15), not a guarantee, and a later change may keep the step open.

#### Scenario: Remote insert while a local step is open
- **GIVEN** a local insert of "test" at index [0,4] is in the open step (not yet debounced/committed)
- **WHEN** a remote insert of "hello" at index [0,5] arrives
- **THEN** the open step is closed and then rebased with the rest of the undo stack, so the resulting text is "hellotest"

#### Scenario: Conflicting remote delete discards the step
- **GIVEN** a local step is open
- **WHEN** a remote delete operation overlaps the step's effective range such that it cannot be transformed
- **THEN** the step is closed, its operations are reduced to Neutral during the rebase, and the step is dropped, leaving nothing for undo to revert

#### Scenario: Buffered local operations are recorded before a remote operation
- **GIVEN** local operations of the current task are buffered because the task hasn't ended
- **WHEN** a remote operation arrives
- **THEN** the buffered operations are recorded into a step and transformed against the remote operation together with the rest of the stack, and none of them is lost

#### Scenario: Typing after a remote operation starts a new step (known limitation)
- **GIVEN** the local user is typing in one paragraph, and the open step holds their keystrokes
- **WHEN** a remote operation arrives for another paragraph, and the local user then types another character right after the last one
- **THEN** that character currently starts a new step, because the flush closed the open step. This pins today's behaviour (design R15)

### Requirement: Undo/redo stack rebasing against remote edits
The system SHALL maintain local undo/redo stacks (`UndoRedoManager`) and rebase (`transformStacks()`) them against incoming remote operations. A remote operation SHALL count as later than every entry. Each entry SHALL be rebased in the document it was recorded in: each stack is processed from the newest entry to the oldest. The entry's inverse is transformed against the remote operation with `againstIsLater: true`, and the inverse of the result becomes the new entry. The remote operation is then carried back past the entry, by transforming it against the entry's original inverse with the default order, before the next older entry is rebased against it. Once the carried operation becomes Neutral, older entries SHALL be left unchanged. The operations inside a step SHALL be rebased the same way, in the order their inverses apply. Operations of a step that become Neutral SHALL be dropped from the step, and a step SHALL be dropped from the stack only when none of its operations remain. The inverse of a text Insert SHALL be a Delete whose range covers the whole inserted text.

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

#### Scenario: Undo does not overwrite a collaborator's newer value
- **GIVEN** the local user set the plugin data key `anchors.color` of block 0 to `red` and then to `green`, as two undo steps, and a collaborator then set it to `blue`
- **WHEN** `undo()` is called
- **THEN** both entries have been dropped and the value stays `blue`; the same holds for a data value

#### Scenario: Older entries are rebased in their own document
- **GIVEN** the local user typed `a` into an empty paragraph, then typed `b` at position 0 as a separate undo step, giving `ba`
- **WHEN** a remote insert of `R` at position 1 arrives, giving `bRa`, and `undo()` is called twice
- **THEN** the first undo removes `b` and the second removes `a`, leaving `R`

#### Scenario: Redo after a remote edit
- **GIVEN** the two undos of the previous scenario, leaving `R`
- **WHEN** a remote insert of `S` at position 1 arrives, giving `RS`, and `redo()` is called twice
- **THEN** the text is `bRaS`

#### Scenario: Undoing a run of backspaces after a remote insert
- **GIVEN** the text `abcd`, where the local user removed `c`, `b` and `a` with Backspace as one batch, leaving `d`
- **WHEN** a remote insert of `Y` at position 0 arrives, giving `Yd`, and `undo()` is called
- **THEN** the text is `abcYd`: the restored characters stay together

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

### Requirement: Data node and value operations
The system SHALL convert a `DataNodeAddedEvent` that is not an initialization event into an `Insert` operation, a `DataNodeRemovedEvent` into a `Delete` operation, and a `ValueModifiedEvent` into a `Modify` operation, each addressed by the event's `DataIndex`. Insert and Delete SHALL carry the removed or added subtree as a one-element `payload` array, or an empty array when the node holds `undefined`, so that it survives JSON. Modify SHALL carry the new value as `payload` and the previous value as `prevPayload`, where either may be any JSON value. The system SHALL ignore `DataNodeAddedEvent`s marked as initialization events: it creates no operation, records nothing for undo, and does not transform the undo/redo stacks against them. `applyOperation` and `ot-server` SHALL convert an operation to model data through one shared helper that unwraps the payload of a `DataIndex` Insert/Delete, where an empty array means `undefined`.

#### Scenario: Local value change is sent and recorded
- **GIVEN** the local user calls `updateValue` for key `items.1.checked` on block 0, changing `false` to `true`
- **WHEN** `CollaborationManager` handles the resulting `ValueModifiedEvent`
- **THEN** it sends a `Modify` operation on `DataIndex(0, 'items.1.checked')` with `payload: true` and `prevPayload: false`, and records it as an undo step

#### Scenario: Local array element insert is sent
- **GIVEN** the local user creates a data node at `items.1` of block 0, whose `items` is an array
- **WHEN** `CollaborationManager` handles the resulting `DataNodeAddedEvent`
- **THEN** it sends an `Insert` operation on `DataIndex(0, 'items.1')` whose `payload` is a one-element array holding the serialized element

#### Scenario: A value key created without initial data
- **GIVEN** a tool registers the value key `caption` on an existing block without initial data
- **WHEN** the `Insert` operation is sent and a peer applies it
- **THEN** the key exists on both sides and holds `undefined`, not `null`, and neither serialized block has a `caption` field

#### Scenario: Initialization events produce no operation
- **GIVEN** a block is added, locally or by a remote operation
- **WHEN** the `DataNodeAddedEvent`s dispatched during its construction reach `CollaborationManager`
- **THEN** no operation is sent, nothing is added to the undo stack, and the undo/redo stacks are not transformed

#### Scenario: Inputs a tool creates for a new block produce no operation
- **GIVEN** a block without its `text` key is added, by the local user or by a remote operation
- **WHEN** the block's tool creates `text` in its constructor as the local user
- **THEN** no operation is sent, nothing is added to the undo stack, and the redo stack is kept

#### Scenario: Inputs a tool creates for a loaded block produce no operation
- **GIVEN** a document whose block lacks its `text` key is loaded with `api.blocks.render()`, for example by the `OTClient` on connect
- **WHEN** the block's tool creates `text` in its constructor as the local user
- **THEN** no operation is sent and nothing is added to the undo stack; both stacks are empty, because `render()` dispatches `core:document:replaced` ("Batching rapid local edits")

#### Scenario: Remote data operations are applied
- **GIVEN** a remote `Insert`, `Delete` or `Modify` operation on a `DataIndex`
- **WHEN** `applyOperation` is called with it
- **THEN** the model contains, or no longer contains, the subtree or value at that key, exactly as on the author's client

Implemented in `src/CollaborationManager.ts`, validated by `src/CollaborationManager.spec.ts`.
