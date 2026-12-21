import { type ModifyOperationData, type Operation, OperationType } from '@editorjs/collaboration-manager';
import { EditorJSModel } from '@editorjs/model';
import type { BlockNodeSerialized, EditorDocumentSerialized } from '@editorjs/sdk';

/**
 * Class to process operations and aplly them to the document state
 */
export class DocumentManager {
  /**
   * Array of applied operations
   */
  #operations: Operation[] = [];

  /**
   * Current document revision
   */
  #currentRev = 0;

  /**
   * Editor model with the current document state
   */
  #model: EditorJSModel;

  /**
   * Promise resolving with currently processed operation
   */
  #operationInProcessing: Promise<Operation | null> | null = null;

  /**
   * DocumentManager constructor function
   * @param identifier - identifier of the document to manage
   */
  constructor(identifier: string) {
    this.#model = new EditorJSModel('server', { identifier });
  }

  /**
   * Return current document revision
   */
  public get currentRev(): number {
    return this.#currentRev;
  }

  /**
   * Process new operation
   * - awaits previous operation to finish processing
   * - processes the new one
   * @param operation - operation from the client to process
   */
  public async process(operation: Operation): Promise<Operation | null> {
    await this.#operationInProcessing;

    return this.#processNextOperation(operation);
  }

  /**
   * Return serialised current state of the document
   */
  public currentModelState(): EditorDocumentSerialized {
    return this.#model.serialized;
  }

  /**
   * Initialises document model with data from the first connected client
   * @param data - document data to initialise
   */
  public initializeDocument(...data: Parameters<EditorJSModel['initializeDocument']>): void {
    this.#model.initializeDocument(...data);
  }

  /**
   * Process next operation
   * - Transform relative to operations in stack if needed
   * - Puts operation to the operations array
   * - Updates models state
   * @param operation - operation to process
   */
  #processNextOperation(operation: Operation): Promise<Operation | null> {
    this.#operationInProcessing = new Promise((resolve) => {
      if (operation.rev! > this.#currentRev) {
        console.error('Operation rejected due to incorrect revision %o', operation);

        return resolve(null);
      }

      const conflictingOps = this.#operations.filter(op => op.rev! >= operation.rev!);
      const transformedOp = conflictingOps.reduce((result, op) => result.transform(op), operation);

      transformedOp.rev = this.#currentRev;

      this.#currentRev += 1;

      this.#operations.push(transformedOp);

      this.#applyOperationToModel(transformedOp);

      resolve(transformedOp);
    });

    return this.#operationInProcessing;
  }

  /**
   * Applies operation to the model
   * @param operation - operation to apply
   */
  #applyOperationToModel(operation: Operation): void {
    switch (operation.type) {
      case OperationType.Insert:
        this.#model.insertData(operation.userId, operation.index, operation.data.payload as string | BlockNodeSerialized[]);
        break;
      case OperationType.Delete:
        this.#model.removeData(operation.userId, operation.index, operation.data.payload as string | BlockNodeSerialized[]);
        break;
      case OperationType.Modify:
        this.#model.modifyData(operation.userId, operation.index, {
          value: operation.data.payload,
          previous: (operation.data as ModifyOperationData).prevPayload,
        });
        break;
      /**
       * Transforming can leave an operation with nothing to change. It still takes a revision and is sent to clients,
       * which acknowledges it to its author
       */
      case OperationType.Neutral:
        break;
      default:
        throw new Error('Unknown operation type');
    }
  }
}
