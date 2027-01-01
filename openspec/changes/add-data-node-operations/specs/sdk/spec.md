## ADDED Requirements

### Requirement: Registered keys are defaults
`BlockToolAdapter.registerTextInputKey` and `registerValueKey` SHALL create a missing key with `isInitialization: true`, at any time they are called, so the key is neither sent to other users nor recorded for undo. Tools SHALL pass only defaults to them, and SHALL set what the user enters with the function `registerValueKey` returns, or with `BlocksAPI`.

#### Scenario: A missing key is registered
- **GIVEN** a block without `checked`
- **WHEN** its tool calls `registerValueKey('checked', false)`
- **THEN** `createData` is called with `isInitialization: true`

#### Scenario: A registered value is changed
- **GIVEN** a tool has registered `checked` as `false`
- **WHEN** it calls the returned function with `true`
- **THEN** the change is an ordinary one, which is sent and recorded

## MODIFIED Requirements

### Requirement: Keyboard shortcut matching and keypath utilities
The system SHALL provide `matchKeyboardShortcut(event, shortcutString)` to test a `KeyboardEvent` against a shortcut string (e.g. `CMD+SHIFT+H`), and re-export the keypath utilities (`get`/`set`/`has`/`insert`/`remove`/`renumberKeys`/`isArrayPosition`/`isAtOrInside`) from `@editorjs/model-types`.

#### Scenario: Matching a shortcut string
- **GIVEN** a `KeyboardEvent` and a shortcut string such as `CMD+SHIFT+H`
- **WHEN** `matchKeyboardShortcut(event, 'CMD+SHIFT+H')` is called
- **THEN** it returns `true` only if the event's modifier keys and key code match the shortcut string exactly

Implemented in `src/utils/keyboardShortcut.ts`, `src/utils/keypath.ts`.
