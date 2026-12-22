## ADDED Requirements

### Requirement: Initialization marker on DataNodeAddedEvent
The system SHALL expose on `DataNodeAddedEvent` a boolean `detail.isInitialization`, which is `true` for data nodes created while a `BlockNode` is being constructed or while the model dispatches that block's `BlockAddedEvent`, or created by the local user while the model dispatches another user's event for that block, and `false` otherwise. It SHALL be the fourth constructor parameter, after `userId`, and default to `false` when a constructor call omits it.

#### Scenario: Distinguishing initialization events
- **GIVEN** a consumer of model events receives a `DataNodeAddedEvent`
- **WHEN** it reads `detail.isInitialization`
- **THEN** it can tell a node created as part of a new block (`true`) from a node added to an existing block (`false`)

### Requirement: Re-creating an event with a new index
The system SHALL provide `BaseDocumentEvent.withIndex(index, userId)`, which returns an event of the same class with the given index and `userId` and the same action and data. When `userId` is omitted, the event's own `userId` SHALL be kept. An event class with additional detail fields SHALL override it to carry them over, and `DataNodeAddedEvent` SHALL carry over `isInitialization`.

#### Scenario: Re-indexed initialization event keeps its marker
- **GIVEN** a `DataNodeAddedEvent` with `isInitialization: true`
- **WHEN** `withIndex` is called with a complete index and a `userId`
- **THEN** the result is a `DataNodeAddedEvent` with that index and `userId`, the same data, and `isInitialization: true`

#### Scenario: Other events keep their data
- **GIVEN** a `ValueModifiedEvent` with `{ value, previous }`
- **WHEN** `withIndex` is called
- **THEN** the result is a `ValueModifiedEvent` with the new index and `userId` and the same `{ value, previous }`

### Requirement: Array positions in data keys
The system SHALL treat a dot-notation data-key segment that is a non-negative integer as a position in an array, in the keypath utilities and in operation transformation. Tools SHALL NOT rely on digit-only object member names. `createDataKey` SHALL throw an error for a key that contains `[` or `]`, naming the key and the dot notation to use instead.

#### Scenario: Numeric segment addresses an array element
- **GIVEN** the data key `items.3.content`
- **WHEN** it is interpreted
- **THEN** `3` is the position of an element in the array at `items`, and `content` is a member of that element

#### Scenario: A key with brackets is rejected
- **GIVEN** a tool addresses an array element as `items[0].content`
- **WHEN** `createDataKey('items[0].content')` is called
- **THEN** it throws an error that points to `items.0.content`, and no data node is created
