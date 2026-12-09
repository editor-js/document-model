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

### Requirement: Data-node events carry the user who made them
`BlockNode.createDataNode` SHALL dispatch `DataNodeAdded` synchronously, with the `userId` of the change, when it is called on a constructed block. While a block is being constructed, its `DataNodeAdded` events SHALL stay deferred to a microtask, so that `BlockAdded` is dispatched first, and SHALL carry no `userId`, because `BlockAdded` already carries the block's data.

#### Scenario: Creating an input on an existing block
- **GIVEN** a constructed block
- **WHEN** the local user creates a data node in it through `insertData` with a `DataIndex`
- **THEN** the model dispatches `DataNodeAdded` before `insertData` returns, with the local user's `userId`

#### Scenario: Constructing a block
- **GIVEN** a block with two inputs is added
- **WHEN** the microtasks queued during its construction have run
- **THEN** listeners have received `BlockAdded` first and then a `DataNodeAdded` for each input, and those `DataNodeAdded` events carry no `userId`

Implemented in `src/entities/BlockNode/index.ts`, validated by its co-located `.spec.ts` and `src/EditorJSModel.integration.spec.ts`.
