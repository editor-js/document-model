## ADDED Requirements

### Requirement: Operations made before the handshake reply
`OTClient` SHALL NOT send operations before the server replies to the handshake. When the reply brings a document, it SHALL drop the operations passed to `send()` before the reply, because that document replaces the one they were made in. When the reply brings no document, it SHALL send them in order.

#### Scenario: Joining a document which is already open
- **GIVEN** user A has the document `server text` open, and user B, who joins it, types `ZZ` before the server replies to the handshake
- **WHEN** the reply brings the document
- **THEN** `ZZ` is not sent, and both users and the server hold `server text`

#### Scenario: Opening a document first
- **GIVEN** a user opens a document nobody else has open, and types before the server replies to the handshake
- **WHEN** the reply arrives without a document
- **THEN** the typed text is sent, and a user who joins later gets it

#### Scenario: Typing after the reply
- **GIVEN** operations made before the reply have been dropped
- **WHEN** the user types again and calls `undo()`
- **THEN** only the new text is sent and undone

Implemented in `src/client/OTClient.ts`, validated by `src/client/OTClient.spec.ts` and `packages/ot-server/src/convergence.spec.ts`.
