## MODIFIED Requirements

### Requirement: Plugin data API
The system SHALL expose `BlocksAPI.getPluginData({ block, plugin })` and `BlocksAPI.updatePluginData({ block, plugin, data, userId? })`, where `block` is a block index or id. `updatePluginData` SHALL merge the given keys into the plugin's entry, attributing the change to `userId` or, when omitted, to the configured user. Each changed key SHALL be recorded as its own modification: one event, and one operation for collaborators, per key. Modifications SHALL be grouped into undo steps by core's rules ("Local undo/redo"), like any other change; a call makes all its modifications synchronously, so a call that writes several keys is undone as one step. `BlocksAPI.insert` and `insertMany` SHALL accept an initial `plugins` map per block.

#### Scenario: Reading plugin data
- **GIVEN** a block with id `b1` whose `plugins.anchors` is `{ id: "intro" }`
- **WHEN** `api.blocks.getPluginData({ block: "b1", plugin: "anchors" })` is called
- **THEN** it returns `{ id: "intro" }`

#### Scenario: Reading absent plugin data
- **WHEN** `getPluginData` is called for a plugin that has no entry on the block
- **THEN** it returns `undefined`

#### Scenario: A plugin named after a member of Object.prototype
- **GIVEN** a block that has no entry for a plugin named `toString`
- **WHEN** `getPluginData({ block: 0, plugin: "toString" })` is called
- **THEN** it returns `undefined`, rather than the function the prototype would answer with

#### Scenario: A key named __proto__ in a stored document
- **GIVEN** a document whose `plugins.anchors` holds a `__proto__` key
- **WHEN** it is loaded and serialized again
- **THEN** the key is still there, because it was held as data rather than reaching a prototype setter

#### Scenario: The first write to a key named after a member of Object.prototype
- **GIVEN** an entry that holds no `toString` key
- **WHEN** `toString` is written for the first time
- **THEN** the change records no previous value, so undoing it removes the key rather than restoring an inherited function

#### Scenario: Editing what was read
- **GIVEN** `getPluginData` returned a plugin's entry
- **WHEN** the caller changes a key on it and passes it to `updatePluginData`
- **THEN** the document is unchanged until that call, which records the change as its own modification

#### Scenario: Writing plugin data
- **WHEN** `api.blocks.updatePluginData({ block: 0, plugin: "anchors", data: { id: "intro" } })` is called
- **THEN** the block at index 0 carries `plugins.anchors.id === "intro"`, and the emitted event's `userId` is the configured user

#### Scenario: Unknown block
- **WHEN** `getPluginData` or `updatePluginData` references a block index or id that does not exist
- **THEN** it throws — naming the id when an id was given, or reporting an out-of-bounds index when an index was given

#### Scenario: Writing several keys at once
- **WHEN** `updatePluginData` is called with two keys in `data`
- **THEN** both are applied, two modifications are recorded, and a single undo reverts both, because they were recorded in the same step

### Requirement: Plugin data changes are undoable
A plugin data change SHALL be recorded by local undo/redo like any other document modification, and SHALL be grouped into undo steps by the same rules as any other change (core's "Local undo/redo"). Undoing it SHALL restore the previous value, including removing a key that did not exist before the change.

#### Scenario: Undoing a first write
- **GIVEN** a block with no `anchors` data, then `updatePluginData` writes `{ id: "intro" }` for `anchors`
- **WHEN** `api.document.undo()` is called
- **THEN** the block serializes without an `anchors` entry, and `api.document.redo()` restores `{ id: "intro" }`

#### Scenario: Undoing an update
- **GIVEN** `plugins.anchors.visible` changed from `true` to `false`
- **WHEN** undo is performed
- **THEN** `visible` is `true` again

#### Scenario: A write that changes nothing adds no undo step
- **GIVEN** `plugins.anchors.visible` is `true` and a plugin writes `{ visible: true }` again
- **WHEN** undo is performed
- **THEN** it reverts the step recorded before that write, because the no-op write recorded nothing of its own

#### Scenario: Several writes in one task are one undo step
- **GIVEN** a plugin calls `updatePluginData` for `anchors` and then for `align` on the same block, in one task
- **WHEN** the task has ended and `api.document.undo()` is called once
- **THEN** both writes are reverted, and `api.document.redo()` re-applies both

#### Scenario: Writes in separate tasks are separate steps
- **GIVEN** a plugin writes `{ visible: false }` for `anchors`, and later, in another task, writes `{ id: "intro" }`
- **WHEN** `api.document.undo()` is called once
- **THEN** only the `id` write is reverted
