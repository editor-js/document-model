## ADDED Requirements

### Requirement: Changed events in the order changes were applied
`EditorJSModel` SHALL dispatch `Changed` and `CaretManagerUpdated` events in the order the changes were applied, through one queue. When a change is made while such an event is being dispatched, for example by a listener, the model SHALL apply it at once, capture its event with its index and `userId`, and dispatch that event only after the current dispatch has reached every listener. Queued events SHALL be dispatched in order before the outermost dispatch returns, also when the model's own dispatch code throws. Caret state SHALL be updated when a change is applied; only the caret event is queued. The model SHALL provide a read-only `isDispatching` getter, which is true while a `Changed` or `CaretManagerUpdated` event is being dispatched, including while the queue is drained, and false otherwise.

#### Scenario: A listener's change is delivered after the change that caused it
- **GIVEN** two `Changed` listeners, A and B, are registered in that order, and A reacts to a text insert *X* by synchronously inserting text *Y*
- **WHEN** *X* is applied
- **THEN** both A and B receive *X* before *Y*, and B receives *Y* only after A has returned

#### Scenario: Queued events keep their context
- **GIVEN** a listener makes a change as a different user while a local event is being dispatched
- **WHEN** the queued event is dispatched
- **THEN** it carries the index and `userId` of the change it describes, not of the event that was being dispatched

#### Scenario: A throwing listener doesn't stop queued events
- **GIVEN** a listener makes a nested change and then throws while an event is being dispatched
- **WHEN** the dispatch finishes (the `EventTarget` reports the listener's exception and carries on)
- **THEN** the current event has reached the remaining listeners, and the queued event has then reached every listener

#### Scenario: Caret events stay behind the changes before them
- **GIVEN** a `Changed` listener reacts to an event by inserting text and then moving the current user's caret
- **WHEN** the outer dispatch finishes
- **THEN** every listener receives the text event before the caret event

#### Scenario: Dispatch state
- **GIVEN** a listener made a nested change while an event is being dispatched
- **WHEN** `isDispatching` is read inside that listener, inside a listener of the queued event, and after the outermost dispatch has returned
- **THEN** it is true in both listeners and false after the dispatch; it is also false when no change is being made

#### Scenario: Nothing outlives the call stack
- **GIVEN** listeners make nested changes several levels deep while one event is dispatched
- **WHEN** the outermost `dispatchEvent` call returns
- **THEN** every queued event has been dispatched, in the order the changes were applied

Implemented in `src/EditorJSModel.ts` (`#listenAndBubbleDocumentEvents`), validated by `src/EditorJSModel.spec.ts`.

### Requirement: Inputs created while a block is added are initialization
`EditorJSModel` SHALL mark a `DataNodeAddedEvent` for a block as an initialization event (`detail.isInitialization`, from `add-data-node-operations`) when it is produced while the model dispatches that block's `BlockAddedEvent`, for example when the block's tool creates a missing input in its constructor. The block SHALL be matched by its `BlockNode`, not by the index in the event. The marked event SHALL keep its `userId` and SHALL be dispatched after the `BlockAddedEvent`, through the event queue. A `DataNodeAddedEvent` produced at any other time SHALL NOT be marked by this rule. This rule adds to the marking that `add-data-node-operations` specifies in "Data node event attribution" and doesn't change it.

#### Scenario: A tool creates a missing input while its block is added
- **GIVEN** a `Changed` listener creates data node `text` in block *X* with `createDataNode` when it receives the `BlockAddedEvent` of *X*, which was added with `data: {}`
- **WHEN** the dispatch finishes
- **THEN** every listener has received the `BlockAddedEvent` first and then a `DataNodeAddedEvent` for `text` marked as an initialization event

#### Scenario: Creating an input outside a block's addition
- **GIVEN** a constructed block, and no `BlockAddedEvent` for it is being dispatched
- **WHEN** the local user creates a data node in it
- **THEN** the `DataNodeAddedEvent` is not marked as an initialization event

#### Scenario: The block's index shifts during its addition
- **GIVEN** while the `BlockAddedEvent` of block *X* at index 1 is dispatched, one listener inserts a block at index 0, and then the tool of *X* creates its missing `text` input
- **WHEN** the events are dispatched
- **THEN** the `DataNodeAddedEvent` for `text` in *X*, now at index 2, is marked as an initialization event

#### Scenario: Another block's addition doesn't mark the input
- **GIVEN** a listener creates a data node in block *Y* while the `BlockAddedEvent` of block *X* is dispatched
- **WHEN** the event is dispatched
- **THEN** it is not marked as an initialization event

Implemented in `src/EditorJSModel.ts`, validated by `src/EditorJSModel.spec.ts` and `src/EditorJSModel.integration.spec.ts`.

### Requirement: Events of removed blocks are not dispatched
`EditorDocument` SHALL NOT bubble an event from a `BlockNode` that is no longer one of its blocks, such as a `DataNodeAddedEvent` from the construction microtask of a block that was removed in the same task.

#### Scenario: A block is removed before its construction microtask runs
- **GIVEN** a block with two inputs is added, and removed again in the same task, for example by an undo deferred from a model listener
- **WHEN** the microtasks queued during its construction run
- **THEN** no listener receives a `DataNodeAddedEvent` for it, and no event with a `blockIndex` of `-1` is dispatched

Implemented in `src/entities/EditorDocument/index.ts` (`#listenAndBubbleBlockEvent`), validated by its co-located `.spec.ts`.
