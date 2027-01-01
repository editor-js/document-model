## MODIFIED Requirements

### Requirement: Shared input registry
The system SHALL maintain an `InputsRegistry` singleton mapping `(blockId, nodeId)` to the corresponding `HTMLElement`, plus a reverse lookup from element to block id and node id, as the single source of truth queried and mutated by both `DOMBlockToolAdapter` and `CaretAdapter`. Adapters SHALL translate data keys to node ids and back through the `NodeIdentityAPI` when they need them, resolving the key of a model event when they handle it, and SHALL NOT store data keys of bound inputs, so inserting or removing array elements requires no update of the registry. On a `DataNodeRemovedEvent`, the adapter SHALL unregister the inputs of the block whose node ids no longer resolve to a key.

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

### Requirement: Inputs bind to existing nodes
The system SHALL bind an input passed to `setInput` to the node at the data key, and SHALL throw `NonExistingKeyError` without registering the input when the key has no node. `setInput` SHALL NOT create data nodes. Binding an element SHALL first clear the element's previous binding and unregister the element previously bound to the node.

#### Scenario: Attaching an input to a missing key
- **WHEN** `setInput` is called with an element for a key with no node
- **THEN** it throws, no data node is created, and the element is not registered

#### Scenario: Reusing an element for another node
- **GIVEN** an element bound to `items.0.content`
- **WHEN** the tool calls `setInput('items.1.content', element)` with the same element
- **THEN** the element is bound only to the node at `items.1.content`

### Requirement: Input events use current keys
While handling a `beforeinput` event, the system SHALL resolve the node id of each registered input it acts on to the data key the node has when the event is handled, and SHALL skip an input whose node has no key. This SHALL include finding the input that holds a collapsed caret, to decide whether a delete is at the edge of an input.

#### Scenario: Deleting a selection across shifted items
- **GIVEN** inputs of three items of one block, and an item inserted above them after they were bound
- **WHEN** the user deletes a selection from the first of the three inputs to the second
- **THEN** text is removed from those two items and from no other

#### Scenario: Backspace at the start of a block
- **GIVEN** a caret at the start of the first input of a block, and a previous block with a text input
- **WHEN** the user presses Backspace
- **THEN** the blocks are merged

#### Scenario: Backspace at the start of a shifted item
- **GIVEN** a caret at the start of an item's input, and an item inserted above it after the input was bound
- **WHEN** the user presses Backspace
- **THEN** the caret moves to the end of the item that is now before it, and the document doesn't change

### Requirement: Detaching inputs
The system SHALL unregister the inputs of removed data nodes itself on a `DataNodeRemovedEvent`, before the tool is notified with `KeyRemoved`. A `setInput(key, undefined)` call for a key at or under the removed key, made while that `KeyRemoved` is dispatched, SHALL change nothing. Outside a removal, `setInput(key, undefined)` SHALL unregister the input of the node currently at the key, and SHALL do nothing when the key has no node.

#### Scenario: A tool detaches the input of a removed item
- **GIVEN** inputs bound to `items.0.content`, `items.1.content` and `items.2.content` of a block
- **WHEN** `items.1` is removed and the tool calls `setInput('items.1.content', undefined)` in its `KeyRemoved` handler
- **THEN** the removed item's input is unregistered, and the input of the item now at `items.1` stays bound

#### Scenario: A tool detaches the input of an existing node
- **GIVEN** an input bound to `items.1.content`
- **WHEN** the tool calls `setInput('items.1.content', undefined)` without any data change
- **THEN** that input is unregistered and the node stays in the model
