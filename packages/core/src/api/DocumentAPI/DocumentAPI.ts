import 'reflect-metadata';

import { EditorJSModel } from '@editorjs/model';
import {
  CoreConfigValidated,
  CoreEventType,
  DocumentAPI as DocumentApiInterface, EventBus,
  type EditorDocumentSerialized,
  EventType,
  type InsertRemoveDataParams,
  type ModifyDataParams,
  type ModelEvents,
  RedoCoreEvent, UndoCoreEvent
} from '@editorjs/sdk';
import { inject, injectable } from 'inversify';
import { TOKENS } from '../../tokens.js';

/**
 * Document API
 *  - provides access to document serialized data
 */
@injectable()
export class DocumentAPI implements DocumentApiInterface {
  /**
   * Editor document model instance
   */
  #model: EditorJSModel;

  /**
   * Editor's config
   */
  #config: CoreConfigValidated;

  /**
   * Editor's event bus instance
   */
  #eventBus: EventBus;

  /**
   * Changes when the document is replaced or the API is destroyed, so requests deferred before that are dropped
   */
  #documentGeneration = 0;

  /**
   * Releases the API's EventBus listener on destroy
   */
  readonly #controller = new AbortController();

  /**
   * DocumentAPI constructor
   * All parameters are injected through the IoC container
   * @param model - Editor's Document Model instance
   * @param config - Editor's config
   * @param eventBus - Editor's event bus instance
   */
  constructor(
    model: EditorJSModel,
    @inject(TOKENS.EditorConfig) config: CoreConfigValidated,
    eventBus: EventBus
  ) {
    this.#model = model;
    this.#config = config;
    this.#eventBus = eventBus;

    eventBus.addEventListener(`core:${CoreEventType.DocumentReplaced}`, () => {
      this.#documentGeneration += 1;
    }, { signal: this.#controller.signal });
  }

  /**
   * Returns serialized document object
   */
  public get data(): EditorDocumentSerialized {
    return this.#model.serialized;
  }

  /**
   * Registers model's update callback. Returns a cleanup function
   * @param callback - callback called on model update
   */
  public onUpdate(callback: (event: ModelEvents) => void): () => void {
    const controller = new AbortController();

    this.#model.addEventListener(EventType.Changed, callback, { signal: controller.signal });

    return () => controller.abort();
  }

  /**
   * Inserts data at the specified index
   * @param params - insert data method params
   * @param [params.userId] - user identifier attributed to the change
   * @param params.index - position in the document tree where data should be inserted
   * @param params.data - text or blocks to insert
   */
  public insertData({ userId = this.#config.userId, index, data }: InsertRemoveDataParams): void {
    this.#model.insertData(userId, index, data);
  }

  /**
   * Removes data at the specified index
   * @param params - remove data method params
   * @param [params.userId] - user identifier attributed to the change
   * @param params.index - Index of the document node to remove
   * @param params.data - removed data
   */
  public removeData({ userId = this.#config.userId, index, data }: InsertRemoveDataParams): void {
    this.#model.removeData(userId, index, data);
  }

  /**
   * Modifies data at the specified index
   * @param params - modify data method params
   * @param [params.userId] - user identifier attributed to the change
   * @param params.index - Index of the document node to modify
   * @param params.data - modification data containing current and previous values
   */
  public modifyData({ userId = this.#config.userId, index, data }: ModifyDataParams): void {
    this.#model.modifyData(userId, index, data);
  }

  /**
   * Undoes the last change in the document.
   * Called from a model listener, it takes effect after the current action's synchronous code
   */
  public undo(): void {
    /**
     * To enable Plugins to cancel the default undo/redo behavior,
     * we have to dispatch event here instead of a direct call
     */
    this.#afterModelDispatch(() => this.#eventBus.dispatchEvent(new UndoCoreEvent()));
  }

  /**
   * Redoes the last undone change in the document.
   * Called from a model listener, it takes effect after the current action's synchronous code
   */
  public redo(): void {
    /**
     * To enable Plugins to cancel the default undo/redo behavior,
     * we have to dispatch event here instead of a direct call
     */
    this.#afterModelDispatch(() => this.#eventBus.dispatchEvent(new RedoCoreEvent()));
  }

  /**
   * Drops deferred undo and redo requests and releases the API's listener
   */
  public destroy(): void {
    this.#documentGeneration += 1;
    this.#controller.abort();
  }

  /**
   * Runs the callback at once, or in a microtask if the model is dispatching an event.
   *
   * During a dispatch the undo managers may not have received the current change yet, and the action may have more
   * changes to make (Enter removes text, then adds a block), so an undo would revert only a part of it.
   * @param callback - undo or redo request
   */
  #afterModelDispatch(callback: () => void): void {
    if (!this.#model.isDispatching) {
      callback();

      return;
    }

    const generation = this.#documentGeneration;

    queueMicrotask(() => {
      /**
       * The request was made for a document that is gone, and would revert a change of the new one
       */
      if (generation === this.#documentGeneration) {
        callback();
      }
    });
  }
}
