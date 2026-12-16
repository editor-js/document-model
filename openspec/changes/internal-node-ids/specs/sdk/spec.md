## ADDED Requirements

### Requirement: Adapter plugins resolve node identity
The system SHALL pass adapter plugins (`EditorjsAdapterPluginConstructor`) a `NodeIdentityAPI` in the `nodeIdentity` field of their constructor params (`EditorjsAdapterPluginParams`, which extends `EditorjsPluginParams`), with `resolveId(block, key)`, returning the id of the node at the key or `undefined` when there is none, and `resolveKey(block, id)`, returning the node's current key or `undefined` when the node has been removed. Tools and non-adapter plugins SHALL NOT receive it, and `EditorAPI` SHALL NOT expose node ids.

#### Scenario: An adapter resolves a key after a shift
- **GIVEN** an adapter plugin holding the id it resolved for `items.1.content`
- **WHEN** an item is inserted at `items.0` and the adapter resolves the id
- **THEN** it gets `items.2.content`

#### Scenario: Tools can't reach node ids
- **WHEN** a block tool is constructed
- **THEN** neither its constructor options nor `EditorAPI` include the node-identity API

### Requirement: Adapters update before notifying tools
The system SHALL call a block tool adapter's `handleModelUpdate` for a model event of its block before dispatching the corresponding `KeyAddedEvent`, `KeyRemovedEvent` or `ValueNodeChangedEvent` to the tool.

#### Scenario: Removal is handled before the tool hears about it
- **GIVEN** a block tool adapter and a tool listening for `KeyRemoved`
- **WHEN** a data node of the block is removed
- **THEN** the adapter's `handleModelUpdate` runs before the tool's `KeyRemoved` listener

### Requirement: Value updaters follow their node
The update function returned by `BlockToolAdapter.registerValueKey` SHALL update the node that was at the key when it was registered, at that node's current key, and SHALL do nothing once the node has been removed or replaced.

#### Scenario: Updating a value after a shift
- **GIVEN** a tool holding the update function it got for `items.1.checked`
- **WHEN** an item is inserted at `items.0` and the tool calls the function
- **THEN** the value at `items.2.checked` is updated and the value at `items.1.checked` is unchanged

#### Scenario: Updating a removed value
- **GIVEN** a tool holding the update function it got for `items.1.checked`
- **WHEN** `items.1` is removed and the tool calls the function
- **THEN** no value is changed or created
