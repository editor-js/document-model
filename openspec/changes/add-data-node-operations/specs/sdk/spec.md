## ADDED Requirements

### Requirement: Registering and removing keys by existence
The system SHALL provide `BlocksAPI.hasData({ block, key })`, returning whether the key exists in the block's data, whatever it holds. `BlockToolAdapter` SHALL use it, not the value returned by `getData`, to decide whether to create a data node in `registerTextInputKey` / `registerValueKey` and whether to remove one in `removeKey`.

#### Scenario: Registering a key after undoing its first change
- **GIVEN** the user checked item 0 of a List block for the first time, which created `items.0.checked`, and undid it, so the key holds `undefined`
- **WHEN** the tool calls `registerValueKey('items.0.checked')`, for example when switching to the checklist style
- **THEN** nothing is thrown, no data node is created, and the returned function updates the existing one

#### Scenario: Registering a value key twice without initial data
- **GIVEN** the tool called `registerValueKey('checked')` without initial data
- **WHEN** it calls `registerValueKey('checked')` again
- **THEN** nothing is thrown and the existing data node is kept

#### Scenario: Removing a key that holds undefined
- **GIVEN** a registered value key that holds `undefined`
- **WHEN** the tool calls `removeKey` with it
- **THEN** the data node is removed
