## ADDED Requirements

### Requirement: Shared undo step grouping
The system SHALL provide `UndoStepGrouper<T>`, which decides where undo steps are cut, so that every undo manager groups changes the same way. It SHALL buffer the items a manager pushes until a 0 ms task-end timer, scheduled by the first item in the empty buffer, fires. A buffer whose items each continue the one before it by the typing rule (a buffer of one item always does) SHALL be added to the open step item by item, each joining the open step if it continues the step's last item and starting a new step otherwise. The chain SHALL be checked only between items of the buffer; each item is then compared with the open step's last item. Any other buffer SHALL close the open step and start a new one with all of its items. The open step SHALL close 500 ms after the last buffer that added to it, and that debounce SHALL be paused while the buffer holds items. When a step closes, the grouper SHALL hand its items, in the order they were pushed, to the manager's callback.

The typing rule SHALL be: a text change continues the one before it when both are inserts or both are removals in the same block and data key, both changes are one character long, counted in Unicode code points, and an insert starts where the previous insert's text ended, or a removal ends where the previous removal started or starts at the same offset. Offsets SHALL be measured in UTF-16 code units, as the model's text offsets are, so a change ends at its start plus its text's `length`. Modifications and non-text changes SHALL never continue anything. The grouper SHALL apply this rule to a description of each item that the manager provides.

#### Scenario: One action is one step
- **GIVEN** a manager pushes a text removal and a block insert in one task
- **WHEN** the task-end timer fires
- **THEN** the open step is closed and handed to the callback, and the two items form a new open step

#### Scenario: Typing continues a step
- **GIVEN** the open step ends with a one-character insert
- **WHEN** a one-character insert that starts right after it is pushed and the task-end timer fires
- **THEN** it joins the open step, and the debounce starts again

#### Scenario: Pasted text is a step of its own
- **GIVEN** the open step ends with an insert of text longer than one character
- **WHEN** a one-character insert that starts right after it is pushed and the task-end timer fires
- **THEN** the open step is closed and the insert starts a new step

#### Scenario: A character is a code point
- **GIVEN** the open step ends with a one-character insert
- **WHEN** an insert of one emoji made of two UTF-16 units (for example 😀) that starts right after it is pushed
- **THEN** it continues the open step

#### Scenario: Adjacency is measured in UTF-16 units
- **GIVEN** the open step ends with an insert of 😀 (two UTF-16 units) at offset 3
- **WHEN** a one-character insert at offset 5 is pushed and the task-end timer fires
- **THEN** it continues the open step, while an insert at offset 4 would start a new one

#### Scenario: Several keystrokes in one buffer
- **GIVEN** two adjacent one-character inserts are pushed before the task-end timer fires
- **WHEN** the timer fires
- **THEN** each is added to the open step by the typing rule, as if each had its own task

#### Scenario: Flush, reset and destroy
- **GIVEN** items are buffered and a step is open
- **WHEN** `flush()` is called
- **THEN** the buffer is recorded first and the open step is then closed and handed to the callback; `reset()` instead drops both without calling the callback, and both `reset()` and `destroy()` cancel the task-end timer and the debounce

Implemented in `src/utils/UndoStepGrouper.ts`, validated by its co-located `.spec.ts`.

### Requirement: Document replaced event
The system SHALL provide `DocumentReplacedCoreEvent` (`core:document:replaced`), which Core dispatches after it replaces the model's blocks with `api.blocks.render()` or empties them with `api.blocks.clear()`.

#### Scenario: Rendering or clearing dispatches the event
- **GIVEN** a listener for `core:document:replaced` on the event bus
- **WHEN** `api.blocks.render()` or `api.blocks.clear()` is called
- **THEN** the event is dispatched once, after the model holds the new blocks

Implemented in `src/entities/EventBus/events/core/` and the EventBus core event map, dispatched by core's `BlocksManager.render()` and `clear()`, validated by core's `BlockManager.spec.ts`.
