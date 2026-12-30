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
   * Document the history starts from
   */
  #initialDocument: EditorDocumentSerialized;

  /**
   * Identifier of the document
   */
  readonly #identifier: string;

  /**
   * Promise resolving with currently processed operation
   */
  #operationInProcessing: Promise<Operation | null> | null = null;

  /**
   * DocumentManager constructor function
   * @param identifier - identifier of the document to manage
   */
  constructor(identifier: string) {
    this.#identifier = identifier;
    this.#model = new EditorJSModel('server', { identifier });
    this.#initialDocument = this.#model.serialized;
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
   * @returns processed operation, or null if it can't be applied to the document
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
    this.#initialDocument = this.#model.serialized;
  }

  /**
   * Builds the document again from the operations processed so far.
   * An operation can fail when a part of it has already been applied, and clients never receive that part
   */
  #restoreModel(): void {
    this.#model = new EditorJSModel('server', { identifier: this.#identifier });
    this.#model.initializeDocument(this.#initialDocument);
    this.#operations.forEach(operation => this.#applyOperationToModel(operation));
  }

  /**
   * Process next operation
   * - Transform relative to operations in stack if needed
   * - Updates models state
   * - Puts operation to the operations array
   *
   * An operation which can't be applied is rejected without taking a revision, so others can still change the document
   * @param operation - operation to process
   */
  #processNextOperation(operation: Operation): Promise<Operation | null> {
    this.#operationInProcessing = new Promise((resolve) => {
      if (operation.rev! > this.#currentRev) {
        console.error('Operation rejected due to incorrect revision %o', operation);

        return resolve(null);
      }

      try {
        const conflictingOps = this.#operations.filter(op => op.rev! >= operation.rev!);
        const transformedOp = conflictingOps.reduce((result, op) => result.transform(op), operation);

        this.#applyOperationToModel(transformedOp);

        transformedOp.rev = this.#currentRev;

        this.#currentRev += 1;

        this.#operations.push(transformedOp);

        resolve(transformedOp);
      } catch (error) {
        console.error('Operation rejected because it can\'t be applied %o', error);

        this.#restoreModel();

        resolve(null);
      }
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
