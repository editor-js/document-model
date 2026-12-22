import 'reflect-metadata';

import { inject, injectable } from 'inversify';
import { EditorJSModel } from '@editorjs/model';
import {
  BlockIndex,
  CoreConfigValidated,
  CoreEventType,
  DataIndex,
  EventAction,
  EventBus,
  EventPayloadBase,
  EventType,
  type ModelEvents,
  ModifiedEventData,
  PluginDataIndex,
  RedoCoreEvent,
  TextFormattedEvent,
  TextIndex,
  TextUnformattedEvent,
  UndoCoreEvent,
  UndoStepGrouper,
  type UndoTextChange
} from '@editorjs/sdk';
import { TOKENS } from '../tokens.js';

/**
 * UndoRedoManager is a core component that provides local undo/redo history
 * for single-user editing.
 *
 * It listens to document model events directly, groups them into steps with the
 * shared UndoStepGrouper (one step per user action, or per run of typing), and
 * re-applies or inverts them through the model when undo/redo is requested.
 *
 * This component is intentionally designed for single-user scenarios only and
 * has no dependency on Operational-Transformation (OT) infrastructure.
 */
@injectable()
export class UndoRedoManager {
  /**
   * Editor Model instance to apply undo/redo operations back to the document.
   */
  #model: EditorJSModel;

  /**
   * Editor configuration (provides the current user id).
   */
  #config: CoreConfigValidated;

  /**
   * Stack of steps that can be undone.
   * Each entry lists the step's events in the order they are reverted, the latest first
   */
  #undoStack: EventPayloadBase<EventAction>[][] = [];

  /**
   * Stack of steps that can be redone.
   */
  #redoStack: EventPayloadBase<EventAction>[][] = [];

  /**
   * Decides which events make up a step
   */
  readonly #grouper = new UndoStepGrouper<EventPayloadBase<EventAction>>({
    describe: event => this.#describeTextChange(event),
    onStep: events => this.#undoStack.push(events.reverse()),
  });

  /**
   * Flag to properly handling events that are triggered by undo/redo operations
   */
  #isApplying = false;

  /**
   * True after the document was replaced from a model listener, while events of the previous document may still be queued
   */
  #isReplacing = false;

  /**
   * Releases the manager's model and EventBus listeners on destroy
   */
  readonly #controller = new AbortController();

  /**
   * UndoRedoManager constructor.
   * All parameters are injected through the IoC container.
   * @param model - Editor's Document Model instance
   * @param eventBus - Editor's EventBus instance
   * @param config - Editor validated configuration
   */
  constructor(
    model: EditorJSModel,
    eventBus: EventBus,
    @inject(TOKENS.EditorConfig) config: CoreConfigValidated
  ) {
    this.#config = config;
    this.#model = model;

    const { signal } = this.#controller;

    model.addEventListener(EventType.Changed, (e: ModelEvents) => this.#handleEvent(e), { signal });

    eventBus.addEventListener(`core:${CoreEventType.Undo}`, (event: UndoCoreEvent) => {
      if (event.defaultPrevented) {
        return;
      }

      this.undo();
    }, { signal });

    eventBus.addEventListener(`core:${CoreEventType.Redo}`, (event: RedoCoreEvent) => {
      if (event.defaultPrevented) {
        return;
      }

      this.redo();
    }, { signal });

    /**
     * Recorded steps refer to the previous document, so replaying them would corrupt the new one
     */
    eventBus.addEventListener(`core:${CoreEventType.DocumentReplaced}`, () => this.#handleDocumentReplaced(), { signal });
  }

  /**
   * Undoes the last recorded group of events.
   * Records the changes that are still being grouped first, so they are undone too.
   */
  public undo(): void {
    this.#grouper.flush();

    const events = this.#undoStack.pop();

    if (events === undefined) {
      return;
    }

    this.#isApplying = true;

    try {
      events.forEach(e => this.#apply(e));
    } finally {
      this.#isApplying = false;
    }

    this.#redoStack.push(events.map(e => this.#inverse(e)).reverse());
  }

  /**
   * Redoes the last undone group of events.
   */
  public redo(): void {
    this.#grouper.flush();

    const events = this.#redoStack.pop();

    if (events === undefined) {
      return;
    }

    this.#isApplying = true;

    try {
      events.forEach(e => this.#apply(e));
    } finally {
      this.#isApplying = false;
    }

    this.#undoStack.push(events.map(this.#inverse).reverse());
  }

  /**
   * Releases resources held by the manager: its listeners and pending timers
   */
  public destroy(): void {
    this.#grouper.destroy();
    this.#controller.abort();
  }

  /**
   * Applies inverted event back to the document
   * @param event - event to apply
   */
  #apply(event: EventPayloadBase<EventAction>): void {
    switch (event.action) {
      case EventAction.Added:
      case EventAction.Removed:
        /**
         * @todo currently undo of deleting forward sets the caret in the wrong place
         */
        this.#model[event.action === EventAction.Removed ? 'insertData' : 'removeData'](
          event.userId,
          event.index,
          /**
           * Block events carry a single block, while the model inserts and removes lists of blocks
           */
          (event.index instanceof BlockIndex ? [event.data] : event.data) as string
        );
        break;
      case EventAction.Modified:
        this.#model.modifyData(
          event.userId,
          event.index,
          {
            value: (event as EventPayloadBase<EventAction.Modified, ModifiedEventData>).data.previous,
            previous: (event as EventPayloadBase<EventAction.Modified, ModifiedEventData>).data.value,
          }
        );
        break;
    }
  }

  /**
   * Inverse event action type
   * @param event - event to inverse
   */
  #inverse(event: EventPayloadBase<EventAction>): EventPayloadBase<EventAction> {
    let newAction;
    let newPayload = event.data;

    switch (event.action) {
      case EventAction.Added:
        newAction = EventAction.Removed;
        break;
      case EventAction.Removed:
        newAction = EventAction.Added;
        break;
      case EventAction.Modified:
        newAction = EventAction.Modified;
        newPayload = {
          previous: (event.data as ModifiedEventData).value,
          value: (event.data as ModifiedEventData).previous,
        } as ModifiedEventData;
        break;
    }

    return {
      ...event,
      action: newAction,
      data: newPayload,
    };
  }

  /**
   * Clears the history when the document is replaced.
   *
   * If a model listener replaced it, events of the changes made before that are still queued and would be recorded
   * after the reset. The model delivers them synchronously, so events are ignored until a microtask runs. Changes made
   * to the new document in the same task aren't recorded either: they can't be told apart
   */
  #handleDocumentReplaced(): void {
    this.#reset();

    if (!this.#model.isDispatching) {
      return;
    }

    this.#isReplacing = true;

    queueMicrotask(() => {
      this.#isReplacing = false;
    });
  }

  /**
   * Clears the history
   */
  #reset(): void {
    this.#grouper.reset();
    this.#undoStack = [];
    this.#redoStack = [];
  }

  /**
   * Records a model event if it belongs to the current user and can be replayed
   * @param e - model event emitted by EditorJSModel
   */
  #handleEvent(e: ModelEvents): void {
    if (this.#isApplying || this.#isReplacing) {
      return;
    }

    /**
     * Internal history manager doesn't support remote changes
     */
    if (e.detail.userId !== this.#config.userId) {
      return;
    }

    /**
     * The document has changed, so undone steps may not fit it anymore, even if this change can't be undone itself
     */
    this.#redoStack = [];

    if (this.#isReplayable(e.detail)) {
      this.#grouper.push(this.#toRecord(e));
    }
  }

  /**
   * Checks if the model can revert and re-apply the event.
   * Recording any other event would leave a step that does nothing when undone
   * @param event - event to check
   */
  #isReplayable({ action, index }: EventPayloadBase<EventAction>): boolean {
    if (action === EventAction.Modified) {
      /**
       * @todo add DataIndex once EditorDocument.modifyData supports it (see the add-data-node-operations change)
       */
      return index instanceof TextIndex || index instanceof PluginDataIndex;
    }

    return index instanceof TextIndex || index instanceof DataIndex || index instanceof BlockIndex;
  }

  /**
   * Converts a model event to the payload to record.
   * Formatting events carry only the tool, while the model replays modifications as a new and a previous value
   * @param event - event to record
   */
  #toRecord(event: ModelEvents): EventPayloadBase<EventAction> {
    if (event instanceof TextFormattedEvent) {
      return {
        ...event.detail,
        data: {
          value: event.detail.data,
          previous: null,
        },
      };
    }

    if (event instanceof TextUnformattedEvent) {
      return {
        ...event.detail,
        data: {
          value: null,
          previous: event.detail.data,
        },
      };
    }

    return event.detail;
  }

  /**
   * Describes an event for the grouper's typing rule. Returns null for anything but inserted or removed text
   * @param event - recorded event
   */
  #describeTextChange({ action, index, data }: EventPayloadBase<EventAction>): UndoTextChange | null {
    if (action === EventAction.Modified || !(index instanceof TextIndex)) {
      return null;
    }

    return {
      type: action === EventAction.Added ? 'insert' : 'removal',
      blockIndex: index.blockIndex!,
      dataKey: index.dataKey!,
      start: index.textRange![0],
      text: data as string,
    };
  }
}
