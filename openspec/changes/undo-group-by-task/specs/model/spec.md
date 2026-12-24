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

#### Scenario: A queued input keeps its initialization marker
- **GIVEN** a `Changed` listener creates data node `text` in block *X* when it receives the `BlockAddedEvent` of *X*, and `add-data-node-operations` marks that `DataNodeAddedEvent` as an initialization event
- **WHEN** the dispatch finishes
- **THEN** every listener has received the `BlockAddedEvent` first and then the `DataNodeAddedEvent` for `text`, still marked as an initialization event

#### Scenario: A block added from a listener keeps its tool's input marked
- **GIVEN** a `Changed` listener inserts block *X* without its `text` key while a local change is dispatched, so the `BlockAddedEvent` of *X* is queued, and *X*'s tool creates `text` in its constructor when it receives that event
- **WHEN** the queued `BlockAddedEvent` is dispatched
- **THEN** the `DataNodeAddedEvent` for `text` is marked as an initialization event, because *X*'s `BlockAddedEvent` is being dispatched when the input is created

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

### Requirement: Events of removed blocks are not dispatched
`EditorDocument` SHALL NOT bubble an event from a `BlockNode` that is no longer one of its blocks, such as a `DataNodeAddedEvent` from the construction microtask of a block that was removed in the same task.

#### Scenario: A block is removed before its construction microtask runs
- **GIVEN** a block with two inputs is added, and removed again in the same task, for example by an undo deferred from a model listener
- **WHEN** the microtasks queued during its construction run
- **THEN** no listener receives a `DataNodeAddedEvent` for it, and no event with a `blockIndex` of `-1` is dispatched

Implemented in `src/entities/EditorDocument/index.ts` (`#listenAndBubbleBlockEvent`), validated by its co-located `.spec.ts`.

### Requirement: Inputs of a block removed before its queued BlockAdded
While `EditorJSModel` dispatches a queued `BlockAddedEvent` whose `BlockNode` is no longer in the document, every model call addressed to that block's id SHALL NOT throw and SHALL NOT read or change another block that has the same id: a read of a data node (`getDataNode`, and #211's `hasData`) SHALL return `undefined` (`false` for `hasData`), and a write (`createDataNode`) SHALL do nothing. The model SHALL decide this by the `BlockNode` the event was produced for, not by the id. The events themselves SHALL still be dispatched, in order and with the indexes they were produced with.

#### Scenario: A listener adds and removes a block in one dispatch
- **GIVEN** an empty document, and while a local change is dispatched, `Changed` listeners insert block *X* (Paragraph, without its `text` key) at 0 and block *Y* at 1, then remove *X*
- **WHEN** the queued events are dispatched, and *X*'s tool registers `text` in its constructor (`api.blocks.getData`, then `api.blocks.createData`)
- **THEN** the model throws nothing, `getData` returns `undefined`, no data node is created, and listeners receive `BlockAdded` of *X* at 0, `BlockAdded` of *Y* at 1 and `BlockRemoved` of *X* at 0 in that order

#### Scenario: A block with the same id was added again
- **GIVEN** while one event is dispatched, listeners insert block *X*, remove it, and insert a block *X'* with the same id but with its `text` key
- **WHEN** the queued `BlockAddedEvent` of *X* is dispatched and *X*'s tool calls `api.blocks.getData` and `api.blocks.createData`
- **THEN** `getData` returns `undefined` rather than *X'*'s `text`, no data node is created on *X'*, and *X'*'s data is unchanged

Implemented in `src/EditorJSModel.ts`, validated by `src/EditorJSModel.spec.ts` and an integration test through `Core`.
