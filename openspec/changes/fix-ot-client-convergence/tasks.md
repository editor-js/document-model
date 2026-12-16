## 1. Tests

- [ ] 1.1 Add `packages/ot-server/src/convergence.spec.ts`, which drives two `OTClient`s against a real `DocumentManager`, with four failing tests: insert during an in-flight op, same-position inserts, a queued op rebased against a remote insert, and a remote insert arriving with one op in flight and two queued (`xxhyeRlloz`)
- [ ] 1.2 Add failing `OTClient` specs: sent operations carry the base revision taken from the handshake, acks and remote operations; pending operations are rebased against an incoming one. Keep the existing coverage that an incoming operation is transformed against the in-flight one (it already works on `main`)
- [ ] 1.3 Add failing `OperationsTransformer` specs for `againstIsLater` on text-insert ties and same-key value conflicts, and replace the specs pinning order by revision ("against op has no revision → Neutral") for data values and plugin data
- [ ] 1.4 Add failing regression specs for concurrent inserts at different positions: an `OperationsTransformer` spec where an Insert of `abc` at 2 is transformed against an Insert of `Z` at 3 and keeps its position and payload, and a `convergence.spec.ts` case where both clients and the server end with `heabclZlo`
- [ ] 1.5 Add failing `DocumentManager` specs for `Neutral`: overlapping deletions from two clients leave the model as the first deletion left it, advance the revision by two and resolve both operations, and a later operation is still applied
- [ ] 1.6 Add failing `OTClient` specs: a `Neutral` remote operation advances the revision without calling `onRemoteOperation`, and a queued operation neutralized by rebasing is dropped instead of sent
- [ ] 1.7 Add failing specs for the stacks: `Operation.inverse()` of a text Insert covers the inserted range, and undoing `world` after a remote `hello` at the same position leaves `hello`; keep the existing spec that drops a plugin data entry a collaborator has overwritten, and add the same one for a data value
- [ ] 1.8 Add failing `OperationsTransformer` specs: text, block, data-value and plugin-data operations are returned unchanged when transformed against a `Neutral` one at the same index, with either transform order
- [ ] 1.9 Add failing specs that a transform leaves both input operations unchanged (an Insert of `abc` at 1 against a Delete of `ll` at 2 in `hello`), and that `OTClient.send()` doesn't set a revision on the operation it is given
- [ ] 1.10 Add failing specs that a Delete of `ell` at [1, 4] transformed against an Insert of `Q` at 2 has the range [1, 5] and the payload `eQll`, and that its inverse inserts `eQll`; add the same case to `convergence.spec.ts` (`ho` everywhere), in both server orders. Keep the existing spec "should undo all changes if remote user inserts inside of the local user inserted text" passing
- [ ] 1.11 Add failing `OperationsTransformer` specs for an Insert against a Delete: before, at the start, strictly inside (with a payload shorter and longer than the rest of the range), at the end and after it; add the `habceo` and `QQQQ` cases to `convergence.spec.ts` in both server orders. Update the existing specs that expect an Insert to be trimmed
- [ ] 1.12 Add failing `OperationsTransformer` specs for two text Modify operations of the same inline tool with `againstIsLater: true`: equal ranges, covered, overlapping on the left and on the right, and strictly inside (a `BatchedOperation` of two); with the default order, with different tools and with non-overlapping ranges the operation is unchanged. Cover format against unformat. Add the link scenarios to `convergence.spec.ts` in both server orders, and an `UndoRedoManager` spec for the undo one
- [ ] 1.13 Add failing specs that a batch whose first operation becomes `Neutral` keeps its other operations in `OTClient` and in the undo stack

## 2. Implementation

- [ ] 2.1 Thread `againstIsLater` through `Operation.transform`, `BatchedOperation.transform` and `OperationsTransformer`, and use it for the text-insert tie and the last-writer-wins rules of data values and plugin data
- [ ] 2.2 In `OTClient`: set the revision from the handshake, ack (`rev + 1`) and remote operations (`rev + 1`); stamp it on the serialized message, not on the `Operation`, which the undo batch shares; while transforming an incoming operation through `#pendingOperations` (the in-flight operation is its head), rebase each of them against it as transformed through the older ones, using the pending operation as it was before rebasing for the next step
- [ ] 2.3 In `OperationsTransformer`, transform Insert against Insert by start position only (earlier shifts, later leaves it unchanged, tie follows `againstIsLater`) and stop merging the other payload; base the early-exit check in `#transformAgainstTextOperation` on the start position for Inserts instead of the effective range
- [ ] 2.4 In `DocumentManager`, treat `Neutral` as a no-op: skip the model, store it, advance the revision and resolve with it so `OTServer` broadcasts it
- [ ] 2.5 In `OTClient`, advance the revision for `Neutral` remote operations and drop queued operations that rebasing neutralizes
- [ ] 2.6 Remove the unused `#resolvedOperations`
- [ ] 2.7 In `UndoRedoManager.transformStack`, transform the inverse of each entry with `againstIsLater: true` and store the inverse of the result; make `Operation.inverse()` of a text Insert return a Delete over the inserted range
- [ ] 2.8 In `OperationsTransformer`, return the operation unchanged when `against` is `Neutral`, before dispatching on the index type
- [ ] 2.9 In `Operation.from()`, copy the `data` object instead of sharing it
- [ ] 2.10 In `#transformAgainstTextInsert`, add the inserted text to the payload of a Delete whose range contains it
- [ ] 2.11 In `#transformAgainstTextDelete`, and in the early-exit check of `#transformAgainstTextOperation`, use the start position of an Insert instead of its effective range
- [ ] 2.12 In `OperationsTransformer`, add the formatting rule for text Modify against text Modify, reading the tool from `payload` or `prevPayload`; let `Operation.transform` return a `BatchedOperation`, and flatten it when an operation inside a batch is split
- [ ] 2.13 In `OTClient` and `UndoRedoManager`, drop a batch only when all of its operations are `Neutral`

## 3. Verify

- [ ] 3.1 `yarn build`, `yarn lint:ci`, `yarn test` for `collaboration-manager` and `ot-server`; flip the 1.4–1.13 specs to passing; update `docs/collaboration.md` where it describes the client steps; `openspec validate fix-ot-client-convergence --type change` passes
