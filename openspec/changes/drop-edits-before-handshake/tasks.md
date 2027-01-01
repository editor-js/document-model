## 1. Reproduce

- [x] 1.1 Add failing specs: `OTClient` with a reply that brings a document and with one that doesn't; real clients and a `DocumentManager`, with edits made before the connection opens and before the reply, by the first and by a later client

## 2. Fix

- [x] 2.1 In `OTClient`, queue operations at once, send nothing before the handshake reply, and clear the queue if the reply brings a document
- [x] 2.2 Describe it in `docs/collaboration.md`

## 3. Verify

- [x] 3.1 Tests and lint pass for `collaboration-manager` and `ot-server`; `openspec validate drop-edits-before-handshake --strict` passes
