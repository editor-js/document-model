import {
  DataNodeAddedEvent,
  type ModelEvents
} from '@editorjs/sdk';
import type {
  UndoCoreEvent,
  EditorAPI,
  EditorjsPlugin,
  EditorjsPluginParams,
  RedoCoreEvent
} from '@editorjs/sdk';
import {
  CoreEventType,
  PluginType
} from '@editorjs/sdk';
import { OTClient } from './client/index.js';
import { BatchedOperation } from './BatchedOperation.js';
import type { Operation } from './Operation.js';
import { type ModifyOperationData, OperationType } from './Operation.js';
import { toModelData } from './toModelData.js';
import { toOperation } from './toOperation.js';
import { UndoRedoManager } from './UndoRedoManager.js';

/**
 * CollaborationManager is a Plugin that listens to document API events and applies operations.
 * It also manages a connection to an OT server, and passes local and remote changes to the undo/redo history.
 */
export class CollaborationManager implements EditorjsPlugin {
  /**
   * Plugin type
   */
  public static readonly type = PluginType.Plugin;

  /**
   * Plugin name used to identify the plugin across the editor
   */
  public static readonly name = 'collaboration';

  /**
   * Editor API instance used to interact with the document
   */
  #api: EditorAPI;

  /**
   * UndoRedoManager instance to manage undo/redo operations
   */
  #undoRedoManager: UndoRedoManager;

  /**
   * Operation of another user which is being applied. The stacks are already transformed against it, so its events are skipped
   */
  #remoteOperation: Operation | null = null;

  /**
   * OT Client
   */
  #client: OTClient | null = null;

  /**
   * Releases the document, undo, redo and ready listeners on destroy
   */
  readonly #controller = new AbortController();

  /**
   * Editor's config
   */
  #config: EditorjsPluginParams['config'];

  /**
   * Creates an instance of CollaborationManager plugin
   * @param params - plugin constructor parameters
   */
  constructor(params: EditorjsPluginParams) {
    const { api, config, eventBus } = params;

    this.#api = api;
    this.#config = config;
    this.#undoRedoManager = new UndoRedoManager();

    const { signal } = this.#controller;

    signal.addEventListener('abort', api.document.onUpdate(this.#handleEvent.bind(this)));

    eventBus.addEventListener(`core:${CoreEventType.Undo}`, (e: UndoCoreEvent) => {
      e.preventDefault();

      this.undo();
    }, { signal });

    eventBus.addEventListener(`core:${CoreEventType.Redo}`, (e: RedoCoreEvent) => {
      e.preventDefault();

      this.redo();
    }, { signal });

    eventBus.addEventListener(`core:${CoreEventType.Ready}`, () => this.#connect(), { signal });
  }

  /**
   * Undo last operation in the local stack
   */
  public undo(): void {
    this.#undoRedoManager.undo(operation => this.applyOperation(operation));
  }

  /**
   * Redo last undone operation in the local stack
   */
  public redo(): void {
    this.#undoRedoManager.redo(operation => this.applyOperation(operation));
  }

  /**
   * Applies operation to the document via API
   * @param operation - operation to apply
   */
  public applyOperation(operation: Operation | BatchedOperation): void {
    /**
     * If operation is a batcher operation, apply all operations in the batch
     */
    if (operation instanceof BatchedOperation) {
      operation.operations.forEach(op => this.applyOperation(op));

      return;
    }

    if (operation.type === OperationType.Neutral) {
      return;
    }

    /**
     * Another user's operation is taken into account even if it changes nothing here, for example when both users have created the same
     * data. It goes before applying, because changes made in response to it are recorded in the document which already has it
     */
    if (operation.userId === this.#config.userId) {
      this.#applyToDocument(operation);

      return;
    }

    const previousOperation = this.#remoteOperation;

    this.#undoRedoManager.transformStacks(operation);
    this.#remoteOperation = operation;

    try {
      this.#applyToDocument(operation);
    } finally {
      this.#remoteOperation = previousOperation;
    }
  }

  /**
   * Passes an operation to the document API
   * @param operation - operation to apply
   */
  #applyToDocument(operation: Operation): void {
    switch (operation.type) {
      case OperationType.Insert:
        this.#api.document.insertData({
          userId: operation.userId,
          index: operation.index,
          data: toModelData(operation),
        });
        break;
      case OperationType.Delete:
        this.#api.document.removeData({
          userId: operation.userId,
          index: operation.index,
          data: toModelData(operation),
        });
        break;
      case OperationType.Modify:
        this.#api.document.modifyData({
          userId: operation.userId,
          index: operation.index,
          data: {
            value: operation.data.payload,
            previous: (operation.data as ModifyOperationData).prevPayload,
          },
        });
        break;
      default:
        throw new Error('Unknown operation type');
    }
  }

  /**
   * Handles document update events
   * @param e - model event to handle
   */
  #handleEvent(e: ModelEvents): void {
    /**
     * Every client creates such nodes on its own, so they are neither sent nor recorded, and don't affect what has been recorded
     */
    if (e instanceof DataNodeAddedEvent && e.detail.isInitialization) {
      return;
    }

    const isLocal = e.detail.userId === this.#config.userId;

    if (!isLocal && this.#remoteOperation !== null && e.detail.userId === this.#remoteOperation.userId) {
      return;
    }

    const operation = toOperation(e);

    if (operation === null) {
      return;
    }

    /**
     * The document can also be changed by someone else without applyOperation(), for example when it is rendered again or cleared
     */
    if (!isLocal) {
      this.#undoRedoManager.transformStacks(operation);

      return;
    }

    void this.#client?.send(operation);
    this.#undoRedoManager.record(operation);
  }

  /**
   * Connects to the OT server if a collaboration server is configured
   */
  #connect(): void {
    if (this.#config.collaborationServer === undefined) {
      return;
    }

    this.#client = new OTClient(
      this.#config.collaborationServer,
      this.#config.userId,
      (data) => {
        if (!data) {
          return;
        }

        this.#api.blocks.render(data);
      },
      (op) => {
        this.applyOperation(op);
      }
    );

    void this.#client.connectDocument(this.#api.document.data);
  }

  /**
   * Destroys the plugin instance: drops the changes which aren't on the undo stack yet, removes its listeners and closes the connection
   */
  public destroy(): void {
    this.#undoRedoManager.destroy();
    this.#controller.abort();
    this.#client?.close();
    this.#client = null;
  }
}
