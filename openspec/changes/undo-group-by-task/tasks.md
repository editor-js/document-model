The tasks that don't depend on `add-data-node-operations` (#211) or `fix-ot-client-convergence` (#210) are done first; the rest start after both are implemented: tasks below rely on `isInitialization`, data-node and value operations, and newest-first stack rebasing from #210.

## 1. Shared grouper (`@editorjs/sdk`)

- [x] 1.1 Write failing tests for `UndoStepGrouper` with Jest fake timers, for the sdk spec scenarios and design D1, D2, D7, D11:
  - should start a new step with all buffered items when the buffer breaks the typing chain
  - should add items of a typing-only buffer one by one, as if each had its own task
  - should continue a step with a one-character insert right after the previous insert, and with Backspace and Delete removals
  - should never continue a step when either change is longer than one character, or with a modification or a non-text change
  - should count characters in code points, so a two-unit emoji continues typing
  - should measure adjacency in UTF-16 units, so after 😀 at offset 3 a keystroke at 5 continues the step and one at 4 doesn't
  - should treat a one-item buffer as typing, and check the chain only between buffer items
  - should close the open step 500 ms after the last buffer that added to it
  - should pause the debounce while items are buffered, so an overdue debounce doesn't split typing
  - should record the buffer, then close the open step, on `flush()`
  - should drop the buffer and the open step without calling the callback on `reset()`, and cancel both timers on `reset()` and `destroy()`
- [x] 1.2 Implement `UndoStepGrouper<T>` in `packages/sdk/src/utils/UndoStepGrouper.ts` and export it. Add short JSDoc where the task-end timer is scheduled and on the method that records the buffer: what a task is, why a 0 ms timer marks its end (it runs after the handler and its microtasks, such as `BlockNode`'s `DataNodeAddedEvent`s), why not `queueMicrotask` or `requestAnimationFrame`, and that two input tasks can land in one buffer when the next one is already queued (design D3)
- [x] 1.3 Add `CoreEventType.DocumentReplaced` (`document:replaced`) and `DocumentReplacedCoreEvent`, and add it to the EventBus core event map so listeners are typed (design D9)

## 2. Model event order (`@editorjs/model`)

- [x] 2.1 Write failing tests for the model spec scenarios: a listener's change is delivered to every listener after the change that caused it, queued events keep their index and `userId`, a throwing listener doesn't stop queued events, caret events stay behind the changes before them, `isDispatching` is true during a dispatch and while the queue drains, and false otherwise, and all queued events are dispatched before the outermost dispatch returns (design D6)
- [x] 2.2 Queue `Changed` and `CaretManagerUpdated` events dispatched while another is being dispatched in `EditorJSModel` through one queue, drain it in order in a `finally`, keep updating caret state when changes are applied, and add a read-only `isDispatching` getter
- [ ] 2.3 Write a failing test for the model scenario "A queued input keeps its initialization marker", then make sure the queue keeps the marker #211 sets when the event is produced (design D13). Write a failing test for "A block added from a listener keeps its tool's input marked", then make the queue add *X*'s `BlockNode` to #211's set of blocks whose `BlockAdded` is being dispatched right before it dispatches the queued event, and remove it right after (design D13). Write failing tests for "Inputs of a block removed before its queued BlockAdded" (removed block, and a block with the same id added again), then make data reads return `undefined` (`false` for `hasData`) and `createDataNode` do nothing for the block of a queued `BlockAddedEvent` being dispatched whose `BlockNode` is no longer in the document (design D6). Write failing tests for "Events of removed blocks are not dispatched", then make `EditorDocument#listenAndBubbleBlockEvent` drop events from a block that is no longer in the document (design D6)
  - Progress: the guards for removed blocks are done. Left for after #211: keeping the initialization marker in the queue, and `hasData`
- [x] 2.4 Write a dom-adapters test for a `Changed` listener that inserts text and then moves the caret, checking the DOM text is updated before the selection is restored, and run the model, core, dom-adapters and e2e test suites to check that no listener relied on nested events arriving first (design R10)

## 3. Core's `UndoRedoManager`

- [x] 3.1 Switch `packages/core/src/components/UndoRedoManager.spec.ts` and `UndoRedoManager.integration.spec.ts` to Jest fake timers where they aren't already, with `queueMicrotask` left unfaked (`doNotFake: ['queueMicrotask']`) and microtasks flushed with `await Promise.resolve()`, and add an `endTask()` helper that advances the timers by 0 ms. In existing tests that make several changes in one task and expect separate steps, call `endTask()` between changes that stand for separate user actions (design R4):
  - the "should NOT batch …" unit tests
  - the plugin-data integration tests that call `updatePluginData` several times before `undo()`
- [x] 3.2 Write failing tests for the core spec scenarios:
  - should undo several changes made in one task in a single step
  - should redo a whole task in a single step
  - should keep single keystrokes batched as before
  - should make text longer than one character inserted after typing its own step
  - should keep typing before a multi-change task as a separate step
  - should start a new step for typing after a task that ended with a block change
  - should merge typing that continues a replace-selection task into its step
  - should keep consecutive multi-change tasks as separate steps
  - should record buffered events before undo when the task has not ended
  - should ignore remote events while a task is buffered
  - should clear the task timer and the debounce timer on destroy
  - should undo several plugin-data writes made in one task in a single step, including one `updatePluginData` call with two keys (plugin-block-data spec)
  - should batch keystrokes that share a buffer as typing
  - should record a buffer with a keystroke and a block change as one step
  - should not record a Modified event on a PropertyIndex, and still clear the redo stack
  - should clear both stacks and reset the grouper on `core:document:replaced`
  - should undo and redo applying and removing an inline format
  - should not clear the redo stack with its own replay, including a data node the replay re-creates
  - should pause the debounce while events are buffered, keep a step open until 500 ms after the last buffer, and record the buffer before undo with both timers pending (design D7)
- [ ] 3.3 Rebuild `UndoRedoManager` on `UndoStepGrouper`: push replayable local events (design D8), clear the redo stack when any local event arrives outside its own replay, and push each closed step onto the undo stack. `undo()` and `redo()` call the grouper's `flush()` first, and `destroy()` calls the grouper's `destroy()`. Remove `#batch`, `#canAddToBatch` and the debounce from the manager
  - Progress: done except what needs #211: recording `Modified` on a `DataIndex` (`#isReplayable` has a `@todo`) and skipping events marked as initialization
- [x] 3.4 Record `TextFormatted`/`TextUnformatted` events as `{ value: { tool, data }, previous: null }` and `{ value: null, previous: { tool } }` (design D8)
- [x] 3.5 Write failing `DocumentAPI` tests for the core spec "Undo and redo requested during a model dispatch" (synchronous outside a dispatch, a microtask during one, two requests in order), then make `DocumentAPI.undo()`/`redo()` dispatch `core:undo`/`core:redo` with `queueMicrotask` while `model.isDispatching` is true and at once otherwise (design D6). Write failing tests for the scenarios "A deferred undo after the document is replaced" (both `render()` and `clear()`) and "A deferred undo after destroy", then drop deferred requests on `core:document:replaced` and in a `DocumentAPI.destroy()` that `Core.destroy()` calls (design D6). Write a failing `BlockManager.spec.ts` test for the core spec "Splitting a block removes later inputs from last to first" (`c` is removed before `b`), then make `splitBlock` remove the inputs after the split from last to first (design R13)
- [x] 3.6 Write failing tests for re-applying block events (undo of Added and Removed, redo), then wrap a block event's data in a one-item list in `#apply` (design D5)
- [x] 3.7 Write a failing `BlockManager.spec.ts` test for the sdk scenario "Rendering or clearing dispatches the event", then dispatch `core:document:replaced` from `BlocksManager.render()` and `BlocksManager.clear()`, and reset the manager on it (design D9)
- [x] 3.8 Write a `Core` integration test for the model spec "Inputs of a block removed before its queued BlockAdded": listeners add *X* and *Y* and remove *X* in one dispatch, the model throws nothing, *X*'s tool reads `undefined` and creates no data node, and the model events arrive in order with their original indexes (design D6)
- [x] 3.9 Run `yarn test`, `yarn lint` and `yarn test:mutations` (if configured) in `packages/core`

## 4. Core integration tests (real model and BlocksManager)

- [x] 4.1 should undo a mid-paragraph Enter split in one step, and should undo an Enter in a block with three inputs in one step, restoring their order
- [ ] 4.2 Write tests that pin why `DataNodeAddedEvent`s from building a block must stay marked as initialization once steps are grouped by task (#211 tests the marking itself, including inputs that tools register). Their comments should explain it (design D13, R2):
  - should undo and redo a multi-change task that adds a block with text, emitting no `DataNodeRemoved` for its inputs on redo
  - should keep redo available after undoing a block removal, once the microtasks queued while re-adding the block have run
  - should record no step and keep redo when `onModelUpdate` inserts a block without its `text` key and the block's tool creates `text` (design D13)
  - should undo a mid-paragraph Enter from `onModelUpdate` on its `TextRemoved`, and dispatch no event with `blockIndex` `-1` when the new block's construction microtask runs (design D6)
  - Progress: the last test is done, in `undoGrouping.integration.spec.ts`. The others need #211
- [x] 4.3 Write tests for changes made from `onModelUpdate`, through a Core constructed with that callback (design D6):
  - should undo a listener's synchronous change in the same step as the user's change
  - should undo a listener's microtask change in the same step as the user's change
  - should record a listener's change made after the task-end timer as a separate step
  - should undo an index-dependent change made from `onModelUpdate` (text inserted earlier in the same input) and the user's change at the right offsets
  - should undo the whole Enter once, after the task's synchronous code, when `onModelUpdate` calls `api.document.undo()` on its `TextRemoved`, and record no new step
- [x] 4.4 Write tests that pin today's behaviour for listeners that react to an undo (design R6). Their comments should say this is a known limitation, not the wanted behaviour:
  - should not record a listener's synchronous change made while an undo is replayed
  - should clear the redo stack when a listener changes the model in a later task after an undo
- [ ] 4.5 Write tests for replacing the document (design D9):
  - should do nothing on undo after `BlocksManager.render()` replaces the document
  - should do nothing on undo after `BlocksManager.clear()`
  - should record no step for an input a tool creates for a block of a loaded document, with both stacks empty after `render()` (#211's scenario, modified here)
  - Progress: the tests for `render()` and `clear()` are done. The last one needs #211
- [x] 4.6 Write a test that pins the formatting limitation (design R7): typing `**Hello**| world`, Enter and undo gives `**Hello world**`. Its comment should name the follow-up (fragments on `TextRemovedEvent`)

## 5. `CollaborationManager`

- [ ] 5.1 Write failing tests for the collaboration-manager spec scenarios:
  - should undo an Enter split in one step
  - should send each local operation to the server before the step is decided
  - should clear the redo stack as soon as any local change arrives, including `api.blocks.updateValue` and a property change, but not with its own replay
  - should ignore a property change without logging `Unknown event type`
  - should undo an Enter in a block with several inputs in one step
  - should record Enter at the end of a paragraph as a step of the block insert only, with the input its tool creates skipped in the buffer (design D13)
  - should not clear the redo stack on remote changes or changes without a `userId`
  - should undo the whole Enter once when `onModelUpdate` calls `api.document.undo()` during its dispatch, through `Core` with the plugin registered
  - should record buffered operations before transforming the stacks against a remote operation
  - should start a new step for typing after a remote operation in another paragraph, with a comment that this pins known limitation R15
  - should clear both stacks and reset the grouper on `core:document:replaced`
  - should send no operation for an input a tool creates for a block of a loaded document, with both stacks empty after `render()`
  - should keep a step with its remaining operations when a remote operation cancels its first one
- [ ] 5.2 Rebuild `CollaborationManager` batching on `UndoStepGrouper`: push the data-node and value operations from #211 like any other operation and skip events marked as initialization (design D8, D13), reorder `#handleEvent` to split on `userId` first: not local → flush and transform if there is an operation, then return; local outside replay and not initialization → clear redo; then return for events that don't become operations, without logging `Unknown event type` (design D10), push local operations, wrap a closed step in a `BatchedOperation` and `put` it, call `flush()` before `undo()`, `redo()` and `transformStacks()`, and reset on `core:document:replaced` (design D10, D12). Remove `#currentBatch`, `#putBatchToUndo` and the debounce from the manager
- [ ] 5.3 Replace `BatchedOperation.canAdd` with the shared typing rule, and update `BatchedOperation.spec.ts` (design D11)
- [ ] 5.4 Inside #210's fold in `UndoRedoManager.transformStacks()`, drop each operation of a step that becomes Neutral and carry the remote operation on past it, rebuild the step as a `BatchedOperation` from its remaining operations, and drop a step with none left without building an empty batch (design D12)
- [ ] 5.5 Write OT tests for an Enter step and a paste step against remote inserts and removals in the text left in block 0 and block inserts or removals before it (supported), and a test that pins the known loss of a remote insert inside the text moved to block 1 (design R9). Its comment should name the follow-up: transforming block operations' payloads against text operations
- [ ] 5.6 Run `yarn test`, `yarn lint` and `yarn test:mutations` (if configured) in `packages/collaboration-manager`

## 6. Same behaviour in both managers

- [ ] 6.1 Write a shared test table of local change sequences with timer firings (typing, Enter, Enter in a block with several inputs, replace-selection, paste of plain text followed by typing, an emoji, formatting, `updateValue` between steps, plugin-data writes, keystrokes sharing a buffer, an overdue debounce, undo before the task ends) and run it against core's `UndoRedoManager` and `CollaborationManager` without a server, asserting the same document after each `undo()` and `redo()` (collaboration-manager spec, "Same steps as core")

## 7. Docs and wrap-up

- [ ] 7.1 Update `docs/diagrams/undo-redo-flow.mmd` with the shared grouper in both managers
  - Progress: done for core's manager
- [ ] 7.2 Update `docs/collaboration.md`: collaboration undo groups by task through the shared grouper, keeps partly cancelled steps, and resets on `core:document:replaced`
  - Progress: core's section is done
- [ ] 7.3 Run `yarn lint` and `yarn test` from the repo root
- [ ] 7.4 Run `openspec validate undo-group-by-task --type change --strict` and fix any issues
