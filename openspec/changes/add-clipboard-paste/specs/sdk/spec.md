## ADDED Requirements

### Requirement: Paste UI event
The system SHALL export `PasteUIEvent`, `PasteUIEventName` and `PasteUIEventPayload` from `@editorjs/sdk`, modelled on `CopyUIEvent`: `PasteUIEventName` is `'paste'`, so the event is dispatched as `ui:paste`, and its `detail` is `{ nativeEvent: ClipboardEvent }`.

#### Scenario: Dispatching a paste event
- **GIVEN** a `PasteUIEvent` constructed with a native `ClipboardEvent`
- **WHEN** it is dispatched on the `EventBus`
- **THEN** listeners for `ui:paste` receive it, with the native event as `detail.nativeEvent`

Implemented in `src/entities/EventBus/events/ui/PasteUIEvent.ts`, exported from `src/entities/EventBus/events/ui/index.ts`.
