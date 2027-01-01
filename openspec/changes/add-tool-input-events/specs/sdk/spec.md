## ADDED Requirements

### Requirement: Claiming keys through KeydownUIEvent
`KeydownUIEvent` SHALL use the native event's `defaultPrevented` flag as the only signal that a key is claimed. A listener that handles a key SHALL claim it by calling `preventDefault()` on `nativeEvent`, and a listener SHALL NOT act on a key whose `nativeEvent.defaultPrevented` is already `true`. The `EventBus` does not enforce this: every listener still receives the event, so each plugin has to check the flag itself. The contract SHALL be documented for plugin developers in the `KeydownUIEvent` JSDoc and in `docs/plugins.md`.

#### Scenario: A plugin receives a key that is already claimed
- **GIVEN** a block tool or an earlier plugin called `preventDefault()` on the native `keydown` event
- **WHEN** a later plugin's `ui:key-down` listener receives the `KeydownUIEvent`
- **THEN** `nativeEvent.defaultPrevented` is `true`, and the plugin leaves the key alone

#### Scenario: A plugin claims a key
- **GIVEN** a plugin handles a key that is not claimed yet
- **WHEN** it calls `preventDefault()` on `nativeEvent`
- **THEN** listeners registered after it, and `BlocksUI`, see the key as claimed
