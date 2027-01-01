## ADDED Requirements

### Requirement: Initialization marker on DataNodeAddedEvent
The system SHALL expose on `DataNodeAddedEvent` a boolean `detail.isInitialization`, which is `true` for data nodes created while a `BlockNode` is being constructed and for default keys registered by tools, and `false` otherwise. It SHALL be the fourth constructor parameter, after `userId`, and default to `false` when a constructor call omits it.

#### Scenario: Distinguishing initialization events
- **GIVEN** a consumer of model events receives a `DataNodeAddedEvent`
- **WHEN** it reads `detail.isInitialization`
- **THEN** it can tell a node every client creates on its own (`true`) from a change others have to get (`false`)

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
The system SHALL treat a dot-notation data-key segment that is a non-negative integer as a position in an array, in the keypath utilities and in operation transformation. Tools SHALL NOT rely on digit-only object member names. `createDataKey` SHALL throw an error for a key that contains `[` or `]`, naming the key and the dot notation to use instead. `Index.parse` SHALL check data keys the same way.

#### Scenario: Numeric segment addresses an array element
- **GIVEN** the data key `items.3.content`
- **WHEN** it is interpreted
- **THEN** `3` is the position of an element in the array at `items`, and `content` is a member of that element

#### Scenario: A key with brackets is rejected
- **GIVEN** a tool addresses an array element as `items[0].content`
- **WHEN** `createDataKey('items[0].content')` is called
- **THEN** it throws an error that points to `items.0.content`, and no data node is created

#### Scenario: An index with an invalid data key
- **GIVEN** a serialized `DataIndex` or `TextIndex`, also a composite one, with the data key `items[0]`
- **WHEN** `Index.parse` is called with it
- **THEN** it throws

### Requirement: Key paths address own properties only
The keypath utilities SHALL read and write own properties only, so a key named as a member of the prototype is missing until it is set, and no key can change `Object.prototype`.

#### Scenario: A key named __proto__
- **GIVEN** an empty object
- **WHEN** `set` is called with the path `__proto__.x`
- **THEN** the object gets its own property `__proto__`, and other objects have no `x`

## MODIFIED Requirements

### Requirement: Keypath utilities
The system SHALL provide generic dot-path object utilities (`get`, `set`, `has`, `insert`, `remove`, `renumberKeys`, `isArrayPosition`, `isAtOrInside`, `hasPositions`) for reading and mutating nested data by string path, and for checking keys and data: whether a key is a position in an array, whether it is at or inside of another key, and whether data holds array elements or text.

#### Scenario: Reading and mutating by path
- **GIVEN** a nested object and a dot-separated path string
- **WHEN** `get`/`set`/`has`/`insert`/`remove` is called with that path
- **THEN** the corresponding nested value is read, written, checked, inserted, or removed, including array paths (e.g. `items.0.text`)

Implemented in `src/keypath.ts`, validated by `src/keypath.spec.ts`. (Noted in `src/index.ts` as a candidate for extraction into a standalone `@editorjs/utils` package.)
