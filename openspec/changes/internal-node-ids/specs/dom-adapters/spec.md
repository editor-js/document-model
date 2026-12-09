## MODIFIED Requirements

### Requirement: Shared input registry
The system SHALL maintain an `InputsRegistry` singleton mapping `(blockId, nodeId)` to the corresponding `HTMLElement`, plus a reverse lookup from element to node id, as the single source of truth queried and mutated by both `DOMBlockToolAdapter` and `CaretAdapter`. Adapters SHALL translate data keys to node ids and back through the `NodeIdentityAPI` when they need them, resolving the key of a model event when they handle it, and SHALL NOT store data keys of bound inputs, so inserting or removing array elements requires no update of the registry. On a `DataNodeRemovedEvent`, the adapter SHALL unregister the inputs of the block whose node ids no longer resolve to a key.

#### Scenario: Looking up a bound input element
- **GIVEN** a tool has previously bound an `HTMLElement` to a data key of a block via `setInput`
- **WHEN** `CaretAdapter` or `DOMBlockToolAdapter` looks up the input by that key or by the node id it resolves to
- **THEN** the same registered `HTMLElement` is returned

#### Scenario: Inputs follow their nodes when array elements shift
- **GIVEN** inputs bound to `items.0.content`, `items.1.content` and `items.2.content` of a block
- **WHEN** an item is inserted at `items.1` and the user types into the input that was bound to `items.1.content`
- **THEN** the text is inserted into the model at `items.2.content` and rendered in that same input

#### Scenario: Inputs of removed data are dropped
- **GIVEN** inputs bound to the items of a block
- **WHEN** an item is removed
- **THEN** the inputs bound to nodes of the removed item are unregistered, and the remaining inputs stay bound to their own nodes, including the input of the item that now has the removed item's key

Implemented in `src/InputsRegistry/index.ts`.

## ADDED Requirements

### Requirement: Pending input bindings
The system SHALL keep an input passed to `setInput` for a data key that has no node yet as a pending binding keyed by that data key, and SHALL bind it to the node id once a `DataNodeAddedEvent` or `TextAddedEvent` creates a node at that key. Typing into a pending input and reading the selection in it SHALL use its pending key. `setInput` SHALL NOT create data nodes.

#### Scenario: Typing into an input whose node doesn't exist yet
- **GIVEN** a tool called `setInput` for a key with no node in the block
- **WHEN** the user types into that input
- **THEN** the text is inserted at that key, the model creates the node, and the input becomes bound to the new node's id

#### Scenario: Attaching an input doesn't write to the model
- **WHEN** `setInput` is called for a key with no node
- **THEN** no data node is created and no operation is produced

### Requirement: Detaching inputs
The system SHALL unregister the inputs of removed data nodes itself on a `DataNodeRemovedEvent`, before the tool is notified with `KeyRemoved`. A `setInput(key, undefined)` call for the key being removed, made while that `KeyRemoved` is dispatched, SHALL change nothing. Outside a removal, `setInput(key, undefined)` SHALL unregister the input of the node currently at the key and drop a pending binding for the key.

#### Scenario: A tool detaches the input of a removed item
- **GIVEN** inputs bound to `items.0.content`, `items.1.content` and `items.2.content` of a block
- **WHEN** `items.1` is removed and the tool calls `setInput('items.1.content', undefined)` in its `KeyRemoved` handler
- **THEN** the removed item's input is unregistered, and the input of the item now at `items.1` stays bound

#### Scenario: A tool detaches the input of an existing node
- **GIVEN** an input bound to `items.1.content`
- **WHEN** the tool calls `setInput('items.1.content', undefined)` without any data change
- **THEN** that input is unregistered and the node stays in the model
