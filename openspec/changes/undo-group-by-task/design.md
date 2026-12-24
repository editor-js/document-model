## Context

Core's `UndoRedoManager` (`packages/core/src/components/UndoRedoManager.ts`) listens to `EventType.Changed` on `EditorJSModel`.

- **Which events it records.** It ignores remote events (where `detail.userId` isn't the local user) and the events it causes itself while replaying an undo or redo (`#isApplying`).
- **How events become steps.** Recorded events are collected into `#batch`. The batch becomes an undo step (is pushed onto `#undoStack`) either after 500 ms without new events, or when `#canAddToBatch` rejects the next event. `#canAddToBatch` only accepts a text insert or removal that directly continues the previous one in the same `blockIndex`/`dataKey`.
- **A step is already a list of events.** `undo()` and `redo()` replay the whole list, so grouping only depends on where steps are cut.
- **Not every recorded event can be replayed.** `EditorDocument.modifyData` handles `Modified` only for a `TextIndex` (formatting) and a `PluginDataIndex`. A `Modified` event on a `DataIndex` (`api.blocks.updateValue`) or a `PropertyIndex` is recorded, but replaying it does nothing: undo uses up a step and changes nothing.
- **Core can't replay formatting either.** `TextFormattedEvent` and `TextUnformattedEvent` carry `{ tool, data }`, but `#apply` reads `value`/`previous` from them and calls `modifyData` with both `undefined`. `modifyData` then destructures `undefined` and throws, after the step has already been popped, so the step is lost and the document is left half-reverted. Collaboration converts these events correctly (`CollaborationManager#handleEvent`).
- **Replacing the document doesn't reset history.** `api.blocks.render()` and `api.blocks.clear()` replace the model's blocks through `initializeDocument` and `clearBlocks`. Both dispatch their events without a `userId` (`clearBlocks` removes every block through `removeBlock`, which dispatches a `BlockRemovedEvent`), so core ignores them and collaboration treats them as remote edits. The stacks keep steps that refer to the previous document.

Every user action in the editor runs synchronously inside one browser task: a keydown or `beforeinput` handler, a `paste` handler, a toolbar click. The model changes it causes are dispatched synchronously within that task. The only deferred events are the `DataNodeAddedEvent`s that `BlockNode` queues with `queueMicrotask` during construction, and microtasks still run before the task's end callback (`setTimeout(0)`). Those events reach the manager without a `userId` (the re-wrap in `EditorJSModel` reads `getContext()` after it has been popped), so they are not recorded today. That is correct, because `BlockAdded` already carries the block's data. But `createDataNode` queues its event in a microtask in every case, not only during construction, so a data node created later (`api.document.insertData` with a `DataIndex`, including an undo that re-creates a removed input) also loses its `userId`: neither manager records it, and collaboration never sends it to the OT server. `add-data-node-operations` fixes this (see below).

`BlockManager.splitBlock` in the middle of a text emits `TextRemoved`, a `DataNodeRemoved` for each input after the split input (in a block with several inputs), then `BlockAdded`. With today's rule that is two or more undo steps for one Enter.

**There are two undo managers, and the default editor uses the other one.** `@editorjs/collaboration-manager` has its own undo: it turns model events into OT `Operation`s, batches them into `BatchedOperation`s with its own typing rule (`BatchedOperation.canAdd`) and a 500 ms debounce, and rebases its stacks against remote operations. It cancels `core:undo`/`core:redo` whenever it is registered, with or without a `collaborationServer`. The default `@editorjs/editorjs` bundle always registers it, so in the default editor core's manager never handles undo. Collaboration may later leave the default bundle, and core's manager would then take over. Users must not notice that switch, so both managers have to cut steps the same way.

**This change builds on `add-data-node-operations` (#211)**, which is stacked on `fix-ot-client-convergence` (#210). It takes the following from #211 and doesn't specify them again, except for the two requirements D9 overrides:

- `DataNodeAddedEvent.detail.isInitialization`, set for data nodes created while a `BlockNode` is constructed and for inputs a tool creates while its block's `BlockAdded` is dispatched (#211 D9), and kept through bubbling by `BaseDocumentEvent.withIndex()`; both managers skip marked events;
- synchronous, attributed `DataNodeAdded` from `createDataNode` on a constructed block;
- `modifyData` and replace-on-insert for a `DataIndex`, which make `api.blocks.updateValue` replayable;
- data-node and value operations in collaboration (`Insert`/`Delete`/`Modify` on a `DataIndex`), their transform rules, array positions included;
- rebasing the collaboration stacks newest entry first, each in its own document, with the remote operation as the later one, so undo never overwrites a collaborator's newer value. The rule is #210's; #211 uses it for data operations (its D8).

On top of that, this change groups steps in both managers, orders model events, and resets history on a replaced document. D13 says how #211's marking of tool-created inputs works with the event queue.

## Goals / Non-Goals

**Goals:**
- A user action that makes several model changes in one task undoes and redoes as one step.
- **Core's `UndoRedoManager` and `collaboration-manager`'s undo cut steps the same way,** from one shared implementation of the rules (D10).
- Typing keeps today's batching, under one typing rule for both managers (D11).
- A multi-change action is always kept separate from typing that comes before it.
- No event-payload change. Public additions: the `core:document:replaced` event (D9) and the `UndoStepGrouper` export (D10). `EditorJSModel` gets a read-only `isDispatching` getter that core uses (D6); the plugin `DocumentAPI` is unchanged.
- Data-node and value changes, made undoable and collaborative by #211, are grouped like any other change. Inputs that tools register while a block is added are never recorded or sent (#211 D9; D13 below).

**Non-Goals:**
- **Grouping across tasks.** Async actions, such as a file paste that waits for an upload, can't be grouped this way.
- **Changing which manager the default bundle uses.** `@editorjs/editorjs` keeps registering `CollaborationManager`.
- **Rewriting collaboration's OT for steps with several operations.** A step is rebased with #210's fold, operation by operation; this change adds no rule that looks at a step as a whole, unless the OT tests for Enter and paste steps show one is needed (D12, R9).
- **Data-node operations, their transform rules and the `isInitialization` marker.** They come from #211.

## Decisions

### D1. Buffer the current task, decide when it ends

The rules live in the shared grouper (D10), which both managers use, so they apply to core's model events and collaboration's `Operation`s in the same way. The sketch uses the grouper's names; each manager decides what it pushes (D8) and clears its redo stack itself (D10).

```
push(item) ─▶ #buffer.push(item)
              └─ first item in the buffer? → clearTimeout(#debounceTimer)          (D7)
                                            #taskTimer = setTimeout(#recordBuffer, 0)

#recordBuffer():
  items = #buffer; #buffer = []
  typing-only buffer (each item continues the one before it, D11)?
      → each item in turn: continues the open step's last item ? #openStep.push(item)
                                                              : (#closeStep(); #openStep = [item])
  otherwise
      → #closeStep(); #openStep = items
  #debounceTimer = setTimeout(#closeStep, 500)

#closeStep():  hand #openStep to the manager's callback; #openStep = null
```

When the first event arrives, the manager can't yet know whether more events will follow. So it waits until the task ends before deciding.

**The buffer is what gets grouped, not the task itself.** A group is the set of local events collected between two task-end timer callbacks. Usually that is exactly one task, but it can span several (D3, known limitation), and `undo()`, `redo()` and `destroy()` cut it early (D4).

**A buffer that only continues typing is recorded as typing.** If every item in the buffer continues the one before it by the typing rule (D11), the items are added one by one, exactly as if each had its own task: each joins the open step if it continues the step's last item, and starts a new step otherwise. A buffer with a single item always counts as typing-only, so a single keystroke is the simplest case. The chain is only checked between items of the buffer; each item is then compared with the open step's last item. Only a buffer that breaks the text chain somewhere (a block change, a removal followed by an insert, changes in two inputs) is treated as one action.

Each manager clears its redo stack as soon as a local change arrives (D10): core already does, collaboration moves to it.

### D2. A multi-change step can be continued, but never merges backwards

When a buffer that breaks the text chain is recorded, it always closes the open step: earlier typing is never merged into it. Its events then become the open step. A later buffer that only continues typing may continue that step, but only through the existing text rule, which compares against the batch's **last** event.

- After a block-level action (paste of blocks, Enter, conversion) the last event is a block or data event. The text rule never matches those, so the next typing starts a new step.
- After typing over a selection (one task: `TextRemoved` then `TextAdded`), the next keystrokes continue the `TextAdded`. "Replace selection and keep typing" therefore undoes as one step, restoring the selected text. That is how text editors usually behave.

*Alternative considered: seal multi-change steps so that nothing is ever merged into them afterwards.* Rejected. Typing over a selection would undo as "the first character plus the restored selection", and then the rest of the word as a separate step. That is worse than today.

### D3. The end of a task is detected with `setTimeout(0)`

A **task** is one run of the browser's event loop: one input handler (keydown, `beforeinput`, `paste`, a click), everything it does synchronously, and the microtasks it queues. A 0 ms timer scheduled during the task can only run in a later task, so when it fires, the handler and all of its microtasks are done.

- It runs after the current task and all of its microtasks, including the `DataNodeAddedEvent`s that `BlockNode` queues during construction.
- It works the same in every browser and in Node.
- Jest's fake timers control it.

*Alternative considered: `queueMicrotask`.* Rejected. A microtask queued on the first event runs before microtasks queued later in the same task, such as `BlockNode`'s, so their events would fall outside the group. A handler that `await`s would also be split.

*Alternative considered: `requestAnimationFrame`.* Rejected. It doesn't run in background tabs, in Node, or in jsdom tests. It also waits for the next frame, so several input tasks would fall into one group.

*Alternative considered: `MessageChannel`, which fires sooner.* Not needed: the extra delay is invisible to users, because undo first records the buffered events (D4). `MessageChannel` is also harder to fake in tests.

**Known limitation.** The browser doesn't guarantee that the timer runs before the next input task. Whenever the next input task is already queued when the current one ends (fast typing, key repeat, a busy main thread), both tasks run before the timer fires, and their events land in one buffer.

- **Keystrokes only:** the buffer is a text chain, so it is recorded as typing (D1). Nothing changes for the user.
- **A keystroke and a multi-change action** (for example a character and then Enter): the buffer breaks the text chain, so both undo as one step.

This only changes where steps are cut, never which changes are recorded.

The grouper explains this in short JSDoc on `#recordBuffer()` and where the timer is scheduled: what a task is, why a 0 ms timer marks its end, why not `queueMicrotask` or `requestAnimationFrame`, and this limitation.

### D4. Record buffered events before undo, redo and destroy

- `undo()` and `redo()` call the grouper's `flush()`, which runs `#recordBuffer()` (cancelling `#taskTimer`) and then `#closeStep()`.
- `destroy()` cancels `#taskTimer` as well as the debounce timer, and drops the buffer.

`undo()` is normally triggered from a later keydown task, so in practice the buffer is already empty. Recording it first covers programmatic `api.document.undo()` called in the same task as the changes.

### D5. Re-applying block events passes a list of blocks

`BlockAddedEvent` and `BlockRemovedEvent` carry one serialized block in `detail.data`. `EditorDocument.insertData`/`removeData` take `BlockNodeInit[]` for a `BlockIndex` and iterate over it. When `#apply` handles an event whose index is a `BlockIndex`, it passes `[event.data]`. Text, data-node and property events are passed through unchanged.

*Alternative considered: let the model accept a single block.* Rejected: only the undo managers hand event data back to these methods, and collaboration already wraps the block itself, so the fix belongs next to core's replay. If another caller ever needs it, it can move into the model then.

### D6. Changes made by model listeners: order and grouping

Other `Changed` listeners on the model may react to a user's change by changing the model themselves. Core already has one: the integrator's `onModelUpdate` callback, which Core subscribes to the model in its constructor (`packages/core/src/index.ts`). Plugins and tools can subscribe too.

**Today the order is wrong for any manager that isn't the first listener.** A change made synchronously from a listener is dispatched while the outer event is still being handled, so the nested event reaches every listener before the outer event reaches the listeners after the current one. For a user change *A* that makes `onModelUpdate` apply change *B*, a manager subscribed after `onModelUpdate` records *B* before *A*, the reverse of the order the model applied them. Undo then reverts *A* first while *B* is still applied, and a change that depends on indexes is reverted at the wrong position. Both managers are subscribed after `onModelUpdate`: core's is created in `initialize()`, and collaboration's is a plugin.

**The model delivers `Changed` events in the order it applied the changes.** When a change is made while `EditorJSModel` is dispatching a `Changed` event, the model applies it at once, but queues its event and dispatches it after the current dispatch has reached every listener. The queue is drained in order before the outermost dispatch returns, so nothing is delayed past the current call stack. Every listener, both undo managers included, then sees *A* before *B*, whatever order the listeners were registered in.

- The change is in `EditorJSModel#listenAndBubbleDocumentEvents`, which re-dispatches every document event. The event's index and `userId` are captured when it is queued, so the context it was made in is kept. - **Caret events share the queue.** `CaretManagerUpdated` events, including those from `#updateUserCaretByRemoteChange`, go through the same queue as `Changed` events, so a listener that inserts text and then moves the caret has its caret event delivered after the text event. Otherwise `CaretAdapter` would restore a DOM selection before `BlockToolAdapter` had received the text. The caret state itself is updated when the change is applied, as today.
- The queue is drained in a `finally`, so an error thrown inside the model's own dispatch code can't leave events stuck in it. Listener exceptions don't need it: `EditorJSModel` is an `EventTarget`, which reports a listener's exception and carries on dispatching.
- **Undo or redo started from inside a `Changed` listener** (for example `onModelUpdate` calling `api.document.undo()`): the managers registered after that listener haven't received the current event yet. If the undo ran at once, it would record the buffer without that change, and its replayed events would be queued until after the manager had left replay mode, so they would be recorded as new changes. So core's `DocumentAPI.undo()` and `redo()` check the model's read-only `isDispatching` getter. While a `Changed` or caret event is being dispatched, they dispatch `core:undo`/`core:redo` in a microtask (`queueMicrotask`). Otherwise they dispatch it at once, as today. Every undo and redo goes through `DocumentAPI` (the UI's keyboard shortcut, integrators, plugins), so neither manager needs code for this, and the plugin API is unchanged. When the microtask runs, the task's synchronous code has finished and nothing is being dispatched: the managers have received every change of the action, and the replay's events are delivered at once, while the manager is still in replay mode.
- It also fixes the order in which collaboration **sends** nested local operations to the OT server, which today is reversed in the same way.
- Listeners still see the model state after the nested change when they receive the outer event. That is true today as well, for every listener after the one that made the change.
- **A queued event can describe a block that is already gone.** Listeners may add block *X* and remove it again during one dispatch. Both events are queued, so a listener of `BlockAdded` receives *X*'s event only after *X* has left the model; today that listener ran inside the nested call, while *X* still existed. Listeners still receive the same events in the same order with the same indexes as today (`BlockAdded` of *X*, then any later changes, then `BlockRemoved` of *X*). Only what a listener reads from the model differs. The listener that reaches back into the model is `BlockRenderer`: it builds *X*'s tool, and the tool's adapter registers its inputs by *X*'s id, reading with `api.blocks.getData` and then creating missing ones with `api.blocks.createData`. That id no longer resolves, so both calls would throw, or, if a block with the same id was added again in the meantime, they would read and change that other block. So while the model dispatches a queued `BlockAddedEvent` whose `BlockNode` is no longer in the document, model calls addressed to that block's id don't throw: data reads return `undefined` (`false` for #211's `hasData`) and `createDataNode` does nothing. The model decides this by the `BlockNode`, which it already tracks for that dispatch (D13), not by the id. `BlockRenderer` needs no change: the tool is built and destroyed as on `main`, and both core events are dispatched. How the UI applies them is unchanged too: `BlockRenderer` sends `BlockRemovedCoreEvent` synchronously but `BlockAddedCoreEvent` only after `render()`, which can already misplace elements on `main`, and this change doesn't address it (model spec, "Inputs of a block removed before its queued BlockAdded").

*Alternative considered: make core's manager the model's first listener by creating it in Core's constructor.* This was the previous version of this design. Rejected: it can't help collaboration's manager, which is a plugin and is created after `onModelUpdate` is subscribed, so the two managers would record different orders.

*Alternative considered: subscribe `onModelUpdate` after the managers.* Rejected: it fixes only `onModelUpdate`. Plugins and tools registered before a manager can still change the model from a listener.

*Alternative considered: reorder events inside the managers.* Not possible: events carry no sequence number, and a manager isn't on the call stack when the nested event arrives.

*Alternative considered: `afterDispatch(callback)` on the model and the plugin `DocumentAPI`, which runs the callback right after the queue has drained, and which both managers call to defer an undo.* This was the previous version of this design. Rejected:
- It runs when the current model call's dispatch ends, not when the user's action ends, and an action is often several model calls. `splitBlock` calls `removeText` and then `addBlock`. An undo requested by a listener of `TextRemoved` would run between them and revert only the removal. `splitBlock` would then add the new block with the text it read before, so the text would be duplicated, and `BlockAdded` would be recorded as a new step.
- It adds public API whose meaning depends on the model's dispatch, which tools and plugins don't see.
- Nested and sequential calls would need rules of their own. Microtasks already run in the order they were queued.

*Alternative considered: each manager always defers `undo()` and `redo()` with `queueMicrotask`.* Rejected: a plugin can't tell whether the model is dispatching, so every undo would become asynchronous. Code that calls `api.document.undo()` and then makes another change would have that change applied first, and the undo would revert it instead of the user's last action. The rule would also be copied into both managers.

**Limits of the microtask** (R14). It runs after microtasks queued before it in the same task, and before those queued after it. A change that a listener makes in a microtask queued after the undo request, for example an `await` continuation, is applied after the undo and recorded as a new step, which clears the redo stack. In an action whose handler `await`s, the undo may run between its parts; asynchronous actions are already a non-goal. Undo and redo must be requested through `api.document`: a `core:undo` event that a plugin dispatches on the event bus itself is handled at once, even during a dispatch.

**A deferred request is dropped when the document is replaced or core is destroyed first.** `DocumentAPI` keeps a generation number, which it increments on `core:document:replaced` and in a `destroy()` that `Core.destroy()` calls. A deferred request remembers the number it was made with, and its microtask dispatches `core:undo`/`core:redo` only if the number is unchanged. Without it, this holds only by accident: after `destroy()` the managers' listeners are gone, and after `render()` or `clear()` the stacks are empty, but a change made to the new document in the same task would be buffered, recorded, and then undone by a request meant for the old one.

**Construction microtasks of the same task run after the undo.** In an Enter, a listener that requests undo on `TextRemoved` queues the undo before `addBlock` builds the new block, so the block's construction microtask, which dispatches its `DataNodeAdded` events (#211 keeps it), runs after the undo has removed the block. Today `EditorDocument` would still bubble that event, with `blockIndex` `-1`, because a removed block's listener stays attached and `indexOf` no longer finds it. So `EditorDocument` drops events from a block that is no longer in the document (model spec, "Events of removed blocks are not dispatched"). The same happens today whenever a block is removed in the task that added it, so the guard fixes that too.

**Grouping** follows when the listener's change runs:

- **Synchronously during dispatch, or in a microtask** (for example after `await`): it runs before the task-end timer, so it is buffered with the user's changes and undoes in the same step. That is usually what's wanted: a listener that normalizes the user's input is part of the same action.
- **In a later task** (a timer, an animation frame, a network response): it becomes a separate step, by the buffer rules (D1). A listener's `setTimeout(0)` may be queued before or after the task-end timer, depending on whether the listener runs before or after the manager, so such a change may join the step or not. Changes that must join the step should be made synchronously.

A listener's change never reaches a manager while a step is being recorded: recording a step doesn't change the model, so it can't dispatch events.

### D7. The task timer and the debounce do different jobs

- **The task timer decides what goes into a step.** It is scheduled by the first local event in an empty buffer and fires once that task and its microtasks are over.
- **The debounce decides when an open step is closed.** It restarts every time `#recordBuffer()` adds items to the open step, so a step is closed 500 ms after the last task that added to it.

**The debounce is paused while the buffer holds events.** The first event in an empty buffer cancels the debounce timer, and `#recordBuffer()` starts it again. Without this, the debounce could fire between a keystroke's event and its task-end timer, for example when the debounce is overdue on a busy main thread. It would then close the typing batch, and the keystroke would start a new step although it came less than 500 ms after the previous one. With the pause, the 500 ms are always measured between recorded tasks, so "Typing keeps its current batching" holds.

The two timers can't fire in the middle of each other's work. Timers never run during synchronous code or microtasks, and the debounce isn't pending while the buffer holds events. `undo()`, `redo()` and `destroy()` handle both in a fixed order: the task buffer first, then the open batch (D4).

### D8. Record only events the manager can replay

The manager replays an event through `EditorJSModel.insertData`, `removeData` or `modifyData`. It records a local event only when that call can revert and re-apply it:

- `Added` and `Removed` on a `TextIndex`, `DataIndex` or `BlockIndex`;
- `Modified` on a `TextIndex` (formatting), a `PluginDataIndex` or a `DataIndex` (`api.blocks.updateValue`, which #211 makes replayable).

Formatting is replayable only once core records it in the shape `modifyData` expects. Core normalises a `TextFormattedEvent` to `{ value: { tool, data }, previous: null }` and a `TextUnformattedEvent` to `{ value: null, previous: { tool } }` when it records them, as collaboration already does. Today these steps throw on undo (Context); with task grouping, any step that contains a format change would.

Any other local event, today `Modified` on a `PropertyIndex`, is not buffered, so it never produces an empty step. It still clears the redo stack, because the document has changed and the undone steps may no longer fit it.

Collaboration already follows this rule for the events it handles: `#handleEvent` only turns the event types it can replay into operations, and #211 adds `DataNodeAdded`, `DataNodeRemoved` and `ValueModified` to them. So an Enter in a block with several inputs records the removed inputs as `Delete` operations, and undo re-creates them. `DataNodeAdded` events marked `isInitialization` (#211; D13 below) are skipped by both managers: they aren't buffered or sent, and they don't clear the redo stack.

*Alternative considered: implement the `PropertyIndex` case in `EditorDocument.modifyData`.* Deferred: property modifications need their own OT rules in collaboration, as #211 adds for `DataIndex`. Until then, undo skips over a property change.

### D9. Replacing the document resets history

`BlocksManager.render()` and `BlocksManager.clear()` dispatch a new `core:document:replaced` event (`DocumentReplacedCoreEvent` in `@editorjs/sdk`) after they replace the model's blocks. Both managers listen to it and reset: they clear both stacks, and the shared grouper drops its buffer and open step and cancels both timers. For collaboration this also covers the document the `OTClient` renders when it connects.

Without it, a step recorded for the previous document is replayed against the new one. Today replaying a block step in core throws (D5). With the D5 fix, undo would insert a block from the previous document instead, so the reset has to land in the same change.

**Two of #211's requirements are overridden here.** #211's core "Local undo of data node and value changes" and collaboration "Data node and value operations" promise that the redo stack is kept when a tool creates an input for a block of a loaded document. With the reset, loading clears both stacks. So this change carries MODIFIED copies of both requirements, which change only that case: a remote block still keeps the redo stack, and a loaded one ends with empty stacks. Because this change is archived after #211, the copies replace #211's text. Whenever #211 changes either requirement, the copies here must be refreshed from it, or that change is lost on archive.

*Alternative considered: `BlocksManager` calls core's manager directly.* Rejected: collaboration's manager is a plugin and can't be reached that way, so the two managers would behave differently.

*Alternative considered: detect a replaced document from model events.* Rejected: `initializeDocument` and `clearBlocks` dispatch their events without a `userId`, so a manager can't tell a replaced document from a remote edit. Collaboration still treats those events as remote and rebases its stacks against each removed or added block before the event resets them; that is harmless, because the stacks are then cleared.

### D10. One grouper for both managers, in `@editorjs/sdk`

The buffer and step rules move into a small generic class in `@editorjs/sdk`, `UndoStepGrouper<T>`, which both `@editorjs/core` and `@editorjs/collaboration-manager` already depend on. It owns:

- the buffer and the task-end timer (D1, D3);
- the open step and the 500 ms debounce, paused while the buffer holds items (D7);
- the typing rule (D11), applied to a small description of each item that the manager provides: insert, removal or other change, the block and data key, the start offset and the text;
- `flush()`, which records the buffer and closes the open step (used before undo, redo and, in collaboration, before a remote operation is applied to the stacks), `reset()` (D9) and `destroy()`.

When a step closes, it hands the step's items to a callback. Each manager keeps its own storage and replay: core pushes model events onto its stack and replays them through the model (D5), and collaboration wraps `Operation`s into a `BatchedOperation` and keeps its OT stacks.

Each manager still decides what it records (D8). Both clear their redo stack as soon as any local change arrives, recorded or not (a property change too), **except the changes the manager makes itself while replaying an undo or redo**. Core already does this behind `#isApplying`. Collaboration today clears redo only when a batch is committed. It moves the clearing into `#handleEvent`, which splits on the event's `userId` before it checks whether the event became an operation. Today the `operation === null` return comes first, so a property change would never reach the clearing. The new order is:

1. **Not the local user's** (remote, or without a `userId`): if the event became an operation, flush the grouper and transform the stacks; return either way.
2. **Local, outside its own replay** (`#shouldHandleEvents` is true) **and not marked `isInitialization`:** clear the redo stack.
3. **No operation** (a property `Modified`, or any other event it can't replay): return. Such events are ignored on purpose, without the `console.error('Unknown event type')` `#handleEvent` logs for them today.
4. Send the operation to the server, then, outside replay, push it to the grouper.
Remote events, events without a `userId`, and `DataNodeAdded` events marked `isInitialization` never clear it. Sending stays before the `#shouldHandleEvents` check, so the replay's operations are still sent.

*Alternative considered: copy the rules into each manager.* Rejected: the two managers already drifted apart on the typing rule (D11), and the point of this change is that they can't.

### D11. One typing rule

Today core's `#canAddToBatch` and collaboration's `BatchedOperation.canAdd` differ: collaboration never adds a text change longer than one character to a batch, core does; and they compute insert adjacency differently (core: the new insert starts at the previous start plus the previous text's length; collaboration: at the previous start plus one). The shared rule is:

A text change continues the one before it when both are inserts or both are removals, in the same block and data key, **both** changes are one character long, and:
- for an insert, it starts where the previous insert's text ended;
- for a removal, it ends where the previous removal started (Backspace) or starts at the same offset (Delete).

Modifications and non-text changes never continue anything. A **character** is one Unicode code point, so an emoji such as 😀 (two UTF-16 units) is one character. **Offsets**, though, are UTF-16 units, as the model's text offsets are, so a change ends at its start plus its text's `length`: after 😀 is inserted at offset 3, the next keystroke is at offset 5 and continues it. Requiring both changes to be one character keeps pasted or autocompleted text a step of its own, before and after typing.

What changes for users:
- **Core:** text longer than one character inserted right after typing (a paste) is now its own step, and typing right after it starts a new one.
- **Collaboration:** typing right after a pasted string no longer joins the paste's step; it never did in practice, because collaboration's adjacency check only matched one-character inserts.
- **Both:** an emoji written as several code points (a family emoji, a flag) is its own step. Text composed with an input method is split further: the adapter handles each `insertCompositionText` update as a removal of the composed text followed by an insert of the new one, which breaks the typing chain, so every update is its own step. The model events carry no composition information, so a composition update can't be told apart from typing over a selection. → Listed as a known limitation (R11).

### D12. What collaboration needs beyond the grouper

- **Remote operations flush first.** When a remote operation arrives, collaboration calls `flush()` before it transforms its stacks, as it closes the open batch today. Buffered local operations were applied before the remote one, so they must be recorded and transformed with the rest. Flushing also closes the open step, so the local user's typing is split at every remote operation, even one in another input (R15).
- **Operations are sent at once.** Local operations still go to the OT server when they arrive. The grouper only decides undo steps, never what is sent.
- **A step is dropped only when all of it is gone.** Today `transformStack` drops a `BatchedOperation` when its type is `Neutral`, and a batch takes its type from its first operation. With steps of several operations, a remote change could cancel the first one and drop the whole step although the rest still applies. #210 rebases each stack newest entry first: the entry's inverse is transformed against the remote operation with `againstIsLater: true`, and the remote operation is then carried back past the entry's original inverse with the default order. The operations of a step are rebased the same way, in the order their inverses apply, and #211 uses this for data operations (its D8). Inside that fold, an operation of a step that becomes `Neutral` is dropped from the step, and the remote operation is carried on past it to the next one. When the remote operation itself becomes `Neutral`, the operations and steps older than that point are left unchanged, as #210 specifies. A step is then rebuilt as a `BatchedOperation` from its remaining operations, starting with the first; a step with none left is dropped, and no empty `BatchedOperation` is ever built.
- **The fold is still an approximation** (R9): it never moves a remote edit into a block operation's payload.
- **Data-node and value operations come from #211** (D8, D14). The grouper groups them like any other operation. #211 notes that they are never batched; that stops being true once this change lands.

### D13. Inputs that tools register while a block is added keep their marker in the queue

#211 (D9) marks a `DataNodeAdded` for block *X* that is produced while the model dispatches the `BlockAddedEvent` of *X*, such as the `text` input Paragraph creates in its constructor when the block was added with `data: {}`. Both managers skip it, so Enter at the end of a paragraph stays one step with `BlockAdded` only, and redo doesn't replace the input.

With the event queue (D6), that event is no longer dispatched inside the `BlockAdded` dispatch: it is queued and delivered after `BlockAdded` has reached every listener. #211 decides the marker when the event is produced, not when it is delivered, so the queue only has to keep the event as it was captured, marker included, like it keeps its index and `userId`. The managers then see `BlockAdded` first and the marked input after it, in the same buffer.

**A queued `BlockAdded` is tracked when it is dispatched, not when it is queued.** A block can be added from inside a listener, for example `onModelUpdate` inserting a block after the user's change. Its `BlockAddedEvent` is then queued, and `BlockRenderer` builds the tool, which creates its missing input, only when that event is taken from the queue and dispatched. #211 decides the marker while the model dispatches *X*'s `BlockAdded`, using the `BlockNode`s whose event is being dispatched. With the queue, *X*'s `BlockNode` must be in that set while the queued event is dispatched: it is added right before the queue dispatches the event and removed right after, not when the event is re-created and queued in `#listenAndBubbleDocumentEvents`. Otherwise the tool's input would be created after tracking had ended, so it would be unmarked: recorded as a step, clearing redo, and sent to the server (R2).

### D14. Data-node operations and their transforms come from #211

This change used to specify its own rules for transforming data-node inserts and removals. #211 specifies them, array positions and same-key writes included, and this change relies on them: an edit in an input removed concurrently becomes `Neutral`, and an undo that re-creates an input is rebased like any other operation. A removed input's `Delete` holds the input's data as it was when it was removed, so undoing the removal doesn't bring back a remote edit made in it before the removal reached this client (#211, "Stale delete payloads", like R9).

## Alternatives (whole-approach)

- **Explicit `api.document.group(fn)` with a `groupId` on model events.** This was the first draft of this change. Rejected for now:
  - It adds public API and requires every tool and plugin author to remember to use it.
  - It needs `groupId` on events and changes at 24 places in the model.
  - It doesn't fix Enter unless `split` groups its own changes.

  It remains the answer if async actions ever need to be one step. It is compatible with this design, because an explicit group would just override task grouping.
- **Move multi-step actions into core methods that group internally.** Rejected: it would pull paste and other plugin logic back into the headless core.

## Risks / Trade-offs

- **[R1] Grouping is implicit.** Two unrelated programmatic changes made in the same task become one step, for example a plugin that edits on `core:ready` while the document is initialized. → Acceptable: it's rare, and one step is usually what's wanted. If it matters, it can be revisited with the explicit API.
- **[R2] Undo and redo depend on initialization events being skipped** (#211 D1 and D9; D13 above). If a `DataNodeAdded` that belongs to building a block weren't marked, redo of a step that added the block would replace the tool's input (re-creating it in the DOM and, in collaboration, sending a `Delete` and an `Insert`), and undo of a block removal would record the re-created block's data nodes as a new step and clear the redo stack. A plugin that adds an input to a new block from its own `BlockAdded` listener has that input treated as initialization too: not undoable and not sent. → #211 specifies and tests the marking, including inputs that tools register for a new, remote or loaded block. This change adds spec scenarios and integration tests for both paths in grouped steps in both managers, and for an Enter at the end of a paragraph being a step of the block insert only in collaboration. Microtasks are flushed explicitly in those tests (`await Promise.resolve()` with `queueMicrotask` left unfaked), so they can't pass without the events being dispatched.
- **[R3] Behaviour change for existing multi-change actions** (Enter, block conversion, inline formatting across inputs if it emits several events in one task). → Intended. The spec scenarios cover Enter, and the proposal states the change.
- **[R4] Existing tests that make several changes in one task.** Tests that dispatch one event and then call `undo()` still pass, because `undo()` records the buffer first (D4). Tests that make several changes synchronously and expect separate steps don't, because those changes are now one task:
  - unit tests such as "should NOT batch Added events at non-sequential positions" in `UndoRedoManager.spec.ts`;
  - the plugin-data tests in `UndoRedoManager.integration.spec.ts`, which call `updatePluginData` two or three times in one task and expect undo to revert only the last call. With task grouping, undo reverts all of them.

  → Those tests end the task (`endTask()`, which advances fake timers by 0 ms) between changes that stand for separate user actions. Several plugin-data writes in one task becoming one step is intended, and the spec states it.
- **[R5] Two managers, one behaviour.** When both are registered (the default bundle), core's manager also records collaboration's replays as local changes, into stacks that are never used; that is true today and is accepted. Users of the default bundle get collaboration's undo, and users of a bare `Core` get core's. → Both use the shared grouper (D10) and the same typing rule (D11), and shared spec scenarios are tested against both managers, so a later switch of the default bundle doesn't change what users see.
- **[R6] Listeners that react to an undo or redo.** A model listener that changes the model in reaction to an undo or redo isn't handled well. If it does so synchronously, the manager ignores its change (`#isApplying`): the change isn't recorded and stays in the document after the next undo. If it does so in a later task, the change is recorded as a new step, which clears the redo stack. The same is true on `main` today, and task grouping doesn't change it. → Documented as a known limitation and covered by tests that pin the current behaviour. Fixing it (for example by recording listener changes made during replay into the replayed step) is a separate change, to be planned separately.
- **[R7] Formatting isn't restored when removed text is re-inserted.** `TextRemovedEvent` carries only the removed string, and `insertText` joins the inserted text to the formatted node before it. So after typing `**Hello**| world`, Enter and undo, the result is `**Hello world**`. The same is true on `main` today for any text removal. → Documented as a known limitation; the spec's "document equals its state before the task" scenarios are scoped to unformatted text. Fixing it needs fragments on `TextRemovedEvent` (a `model-types` change), proposed as a follow-up.
- **[R8] Property changes are not undoable** (D8). → Documented. Undo skips them until `modifyData` supports `PropertyIndex`. `updateValue` is undoable once #211 lands.
- **[R9] Collaboration can't rebase a step against a remote edit inside text the step moved.** `OperationsTransformer` returns a block or data-node operation unchanged when it is transformed against a text operation, so a remote edit made inside an inserted block never reaches that block's payload. For an Enter step, a remote edit in the text moved to the new block is lost on undo: undo removes the block with the remote text, and puts the stale text back into the old block. Rebasing a step operation by operation with #210's fold (D12) is the approximation the collaboration spec relies on, for typing too ("Undo scope narrows when a remote edit lands inside a char-by-char batch"). → The spec only promises rebasing for remote edits outside the text a step moved: in the text left in the old block, and block inserts or removals before it. Applying remote edits to a block operation's payload is a follow-up OT change. OT tests pin both the supported cases and the known loss.
- **[R10] Queued model events change when listeners hear about nested changes** (D6). Listeners that change the model from inside a `Changed` listener now see other listeners handle that change after the current dispatch, not during their own call. The concrete case is the DOM: a listener that inserts text and moves the caret gets the text into the DOM and the selection restored only after the current dispatch, and caret events must stay behind text events (D6). Block rendering is already asynchronous (`BlockRenderer` awaits `block.render()`), but building the tool isn't: a tool built for a queued `BlockAdded` whose block was removed in the same dispatch must not create inputs, so the model ignores them (D6). → A dom-adapters test covers text insert plus caret move from a `Changed` listener; the model, core, dom-adapters and e2e suites run with the queue.
- **[R11] Text inserted in one go, and each composition update, is its own step** (D11). Pasted text and emoji made of several code points are one step each. Input-method composition is worse: `BlockToolAdapter` handles each `insertCompositionText` update as a removal followed by an insert, so a word composed in several updates takes one undo per update. Android keyboards compose ordinary Latin words this way, so typing a word there may take one undo per keystroke. This isn't made worse by this change: today each update is already one or two steps in both managers. → Documented. Grouping a composition into one step needs composition handling in the adapter (`compositionstart`/`compositionend`, the existing `@todo Handle composition events`) and a composition signal the grouper can use; that is a follow-up (#216), to be checked in real browsers with an IME.
- **[R12] Undoing an unformat loses the format's data.** `TextUnformattedEvent` carries only the tool, so undoing the removal of a link brings the link back without its href. → Documented as a known limitation; a follow-up adds the removed format's data to `TextUnformattedEvent` (a `model-types` change).
- **[R13] Input order with three or more inputs.** `createDataNode` appends the key, so re-creating removed inputs in reverse order would reorder them. → `splitBlock` removes the inputs after the split from last to first, so undo re-creates them in their original order. A scenario with three inputs covers it.
- **[R14] An undo requested from a model listener runs in a microtask** (D6). A listener's change made in a microtask queued after the request is applied after the undo and recorded as a new step. → Documented. Changes that must join the user's step should be made synchronously, as D6 already advises.
- **[R15] A remote operation splits the local user's typing** (D12). Collaboration flushes the grouper before it rebases its stacks, which closes the open step, so typing that continues after any remote operation starts a new step, even when the remote operation is in another input or block. With an active collaborator, a word may undo in several pieces. Core's manager ignores remote events and doesn't split. This is how collaboration behaves on `main` today (`#putBatchToUndo()`). → Documented and pinned by a test as a known limitation, not a guarantee. A follow-up can keep the open step open and rebase it in place, or close it only when the remote operation touches the same input (tracked in #215).

## Migration Plan

No API or data migration. `core:document:replaced` is a new event, so nothing has to change for existing listeners. Rollback is reverting both managers to their own batching, the grouper, the event, the model's event queue and `isDispatching`, the microtask in `DocumentAPI.undo()`/`redo()` and its drop of deferred requests (the generation number and `DocumentAPI.destroy()`), and the input removal order in `splitBlock`. This change lands after #211 and #210.

## Open Questions

None.
