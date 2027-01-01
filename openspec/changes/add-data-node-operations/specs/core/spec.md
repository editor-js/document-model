## ADDED Requirements

### Requirement: Local undo of data node and value changes
The system SHALL record local `DataNodeAddedEvent`, `DataNodeRemovedEvent` and `ValueModifiedEvent`s in `UndoRedoManager` and undo them by removing the node, re-inserting the recorded subtree, or restoring the previous value. It SHALL ignore `DataNodeAddedEvent`s marked as initialization events.

#### Scenario: Undoing a value change without collaboration
- **GIVEN** collaboration is not enabled and the local user toggles `items.0.checked` from `false` to `true`
- **WHEN** `undo()` is called
- **THEN** `items.0.checked` is `false` again

#### Scenario: Initialization events are not recorded
- **GIVEN** collaboration is not enabled
- **WHEN** the local user inserts a block with data
- **THEN** the recorded undo step contains the `BlockAddedEvent` only, not the block's initialization `DataNodeAddedEvent`s

#### Scenario: Inputs a tool registers while its block is added are not recorded
- **GIVEN** collaboration is not enabled, and Enter at the end of a paragraph adds a block with `data: {}`, whose tool registers the `text` input in its constructor
- **WHEN** `undo()` and then `redo()` are called
- **THEN** undo removes the whole block, and redo adds it back with one `text` input, with no `DataNodeRemovedEvent` for `text`

#### Scenario: Inputs a tool creates for a remote or loaded block are not recorded
- **GIVEN** core's `UndoRedoManager` handles undo, and its redo stack holds a step
- **WHEN** a block without its `text` key is added by a remote user or by loading a document, and its tool registers `text` in its constructor as the local user
- **THEN** no undo step is recorded for it, and the redo stack still holds the step

#### Scenario: Undoing an added and a removed block
- **GIVEN** collaboration is not enabled
- **WHEN** the local user adds or removes a block, and `undo()` and then `redo()` are called
- **THEN** undo removes the added block or restores the removed one, and redo repeats the change

### Requirement: Marking defaults in the blocks API
`BlocksAPI.createData` SHALL accept an optional `isInitialization` and pass it to `EditorJSModel.createDataNode`.

#### Scenario: A plugin creates a default key
- **WHEN** `api.blocks.createData({ block, key, initialData, isInitialization: true })` is called
- **THEN** the `DataNodeAddedEvent` is marked as an initialization event, and undo has nothing to do for it
