import type { TextRange } from '@editorjs/sdk';
import { BlockIndex, Index, TextIndex, type BlockNodeSerialized } from '@editorjs/sdk';
import { OperationsTransformer } from './OperationsTransformer.js';

/**
 * Type of the operation
 */
export enum OperationType {
  Insert = 'insert',
  Delete = 'delete',
  Modify = 'modify',
  Neutral = 'neutral'
}

/**
 * Operation payload could be string (for Text operations), or serialized Block data (for Block operations)
 */
type OperationPayload = string | BlockNodeSerialized;

/**
 * Data for the operation
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface InsertOrDeleteOperationData<T extends OperationPayload = any> {
  /**
   * Operation payload
   */
  payload: ArrayLike<T>;
}

/**
 * Data of a Modify operation.
 *
 * The payload is any JSON value, not just an object: a plugin's per-block data holds scalars,
 * so `payload: false` has to be representable.
 */
export interface ModifyOperationData<T = unknown> {
  /**
   * Operation payload
   */
  payload?: T | null;

  /**
   * Previous payload for undo/redo purposes
   */
  prevPayload?: T | null;
}

export interface NeutralOperationData {
  /**
   * Payload for neutral operation could be anything, we dont care about it
   */
  payload: string | BlockNodeSerialized[];
};

/**
 * Serialized operation object
 */
export interface SerializedOperation<T extends OperationType = OperationType> {
  /**
   * Operation type
   */
  type: T;

  /**
   * Serialized index of the operation
   */
  index: string;

  /**
   * Operation data
   */
  data: OperationTypeToData<T>;

  /**
   * Revision of the document operation was applied at
   */
  rev: number;

  /**
   * Identifier of the user who caused the change
   */
  userId: string | number;
}

/**
 * Helper type to convert operation type to operation data interface
 */
export type OperationTypeToData<T extends OperationType> = T extends OperationType.Modify
  ? ModifyOperationData
  : T extends OperationType.Neutral
    ? NeutralOperationData
    : InsertOrDeleteOperationData;

/**
 * Helper type to get invert operation type
 */
export type InvertedOperationType<T extends OperationType> = T extends OperationType.Insert
  ? OperationType.Delete
  : T extends OperationType.Delete
    ? OperationType.Insert
    : T extends OperationType.Neutral
      ? OperationType.Neutral
      : OperationType.Modify;

/**
 * Class representing operation on the document model tree
 */
export class Operation<T extends OperationType = OperationType> {
  /**
   * Operation type
   */
  public type: T | OperationType.Neutral;

  /**
   * Index in the document model tree
   */
  public index: Index;

  /**
   * Operation data
   */
  public data: OperationTypeToData<T>;

  /**
   * Identifier of a user who created an operation;
   */
  public userId: string | number;

  /**
   * Document revision on which operation was applied
   */
  public rev?: number;

  /**
   * Transformer for operations
   */
  #transformer: OperationsTransformer = new OperationsTransformer();

  /**
   * Creates an instance of Operation
   * @param type - operation type
   * @param index - index in the document model tree
   * @param data - operation data
   * @param userId - user identifier
   * @param rev - document revision
   */
  constructor(type: T | OperationType.Neutral, index: Index, data: OperationTypeToData<T> | OperationTypeToData<OperationType.Neutral>, userId: string | number, rev?: number) {
    this.type = type;
    this.index = index;
    this.data = data as OperationTypeToData<T>;
    this.userId = userId;
    this.rev = rev;
  }

  /**
   * Creates an operation from another operation or serialized operation
   * @param op - operation to copy
   */
  public static from<T extends OperationType>(op: Operation<T> | Operation<OperationType.Neutral>): Operation<T>;
  /**
   * Creates an operation from another operation or serialized operation
   * @param json - serialized operation to copy
   */
  public static from<T extends OperationType>(json: SerializedOperation<T>): Operation<T>;
  /**
   * Creates an operation from another operation or serialized operation
   * @param opOrJSON - operation or serialized operation to copy
   */
  public static from<T extends OperationType>(opOrJSON: Operation<T> | SerializedOperation<T>): Operation<T> {
    let index: Index;

    /**
     * Because of TypeScript guards we need to use an if statement here
     */
    if (typeof opOrJSON.index === 'string') {
      index = Index.parse(opOrJSON.index);
    } else {
      index = opOrJSON.index.clone();
    }

    /**
     * Data is copied, so changing the new operation doesn't change the original one
     */
    return new Operation(opOrJSON.type, index, { ...opOrJSON.data }, opOrJSON.userId, opOrJSON.rev);
  }

  /**
   * True if the operation doesn't change the document
   */
  public get isNeutral(): boolean {
    return this.type === OperationType.Neutral;
  }

  /**
   * Checks if both operations insert the same block. It happens when several users restore one block with undo or redo, or move it:
   * a move is a Delete and an Insert of the same block
   * @param other - operation to compare with
   */
  public insertsSameBlock(other: Operation): boolean {
    const [id, otherId] = [this as Operation, other].map(({ type, index, data }) => {
      if (type !== OperationType.Insert || !(index instanceof BlockIndex)) {
        return undefined;
      }

      return (data.payload as BlockNodeSerialized[])[0]?.id;
    });

    return id !== undefined && id === otherId;
  }

  /**
   * Returns effective text range of the operation
   * This method is used to get actual text range for multi-symbol text insertions
   * @returns effective text range of the operation
   */
  public getEffectiveRange(): TextRange {
    const textIndex = this.index as TextIndex;

    if (this.type === OperationType.Insert) {
      /**
       * Only an Insert operation reaches this branch, and its payload is always the inserted
       * text or block list — unlike a Modify payload, which may be any JSON value.
       */
      const { payload } = this.data as InsertOrDeleteOperationData;

      return [textIndex.textRange![0], Math.max(textIndex.textRange![1], textIndex.textRange![0] + payload.length)];
    }

    return textIndex.textRange!;
  }

  /**
   * Returns an inverted operation
   */
  public inverse(): Operation<InvertedOperationType<T>> {
    const index = this.index;

    switch (this.type) {
      case OperationType.Insert: {
        const data = this.data as InsertOrDeleteOperationData;

        /**
         * Range of a text Insert is its position, while Delete has to cover the whole inserted text
         */
        const deleteIndex = index instanceof TextIndex ? index.withTextRange(this.getEffectiveRange()) : index;

        return new Operation(OperationType.Delete, deleteIndex, data, this.userId) as Operation<InvertedOperationType<T>>;
      }
      case OperationType.Delete: {
        const data = this.data as InsertOrDeleteOperationData;

        return new Operation(OperationType.Insert, index, data, this.userId) as Operation<InvertedOperationType<T>>;
      }
      case OperationType.Modify: {
        const data = this.data as ModifyOperationData;

        return new Operation(OperationType.Modify, index, {
          payload: data.prevPayload,
          prevPayload: data.payload,
        }, this.userId) as Operation<InvertedOperationType<T>>;
      }
      case OperationType.Neutral: {
        return new Operation(OperationType.Neutral, index, { payload: [] }, this.userId) as Operation<InvertedOperationType<T>>;
      }

      default:
        throw Error(`Unsupported operation type`);
    }
  }

  /**
   * Transforms the operation against another operation
   *
   * Both operations have to apply to the same document. The result applies to the document after againstOp.
   * Returns a BatchedOperation if the operation is split into several ones
   * @param againstOp - operation to transform against
   * @param againstIsLater - order of the operations: false if againstOp comes before this operation (e.g. server history), true if it comes after
   */
  public transform<K extends OperationType>(againstOp: Operation<K> | Operation<OperationType.Neutral>, againstIsLater = false): Operation<T | OperationType.Neutral> {
    // eslint-disable-next-line @typescript-eslint/no-use-before-define -- used when the method is called, both classes are defined by then
    if (againstOp instanceof BatchedOperation) {
      return againstOp.operations.reduce<Operation>(
        (result, op) => result.transform(op, againstIsLater),
        this
      ) as Operation<T | OperationType.Neutral>;
    }

    return this.#transformer.transform(this, againstOp, againstIsLater);
  }

  /**
   * Serializes an operation
   */
  public serialize(): SerializedOperation {
    return {
      type: this.type,
      index: this.index.serialize(),
      data: this.data,
      userId: this.userId,
      rev: this.rev!,
    };
  }
}

/**
 * Class to batch Text operations (maybe others in the future) for Undo/Redo purposes
 * Transforming a formatting operation can also give a batch, if the operation is split into two.
 *
 * It is in the same file as Operation because the two depend on each other: a batch extends Operation, and Operation.transform() can return
 * a batch. In separate files, importing Operation first would evaluate `extends Operation` before Operation is defined
 */
export class BatchedOperation<T extends OperationType = OperationType> extends Operation<T> {
  /**
   * Array of operations to batch
   */
  public operations: (Operation<T> | Operation<OperationType.Neutral>)[] = [];

  /**
   * Batch constructor function
   * @param firstOperation - first operation to add
   */
  constructor(firstOperation: Operation<T> | Operation<OperationType.Neutral>) {
    super(firstOperation.type, firstOperation.index, firstOperation.data, firstOperation.userId, firstOperation.rev);

    if (firstOperation !== undefined) {
      this.add(firstOperation);
    }
  }

  /**
   * Create a new operation batch from an array of operations
   * @param opBatch - operation batch to clone
   */
  public static from<T extends OperationType>(opBatch: BatchedOperation<T>): BatchedOperation<T>;

  /**
   * Create a new operation batch from a serialized operation
   * @param json - serialized operation
   */
  public static from<T extends OperationType>(json: SerializedOperation<T>): BatchedOperation<T>;

  /**
   * Create a new operation batch from an operation batch or a serialized operation
   * @param opBatchOrJSON - operation batch or serialized operation
   */
  public static from<T extends OperationType>(opBatchOrJSON: BatchedOperation<T> | SerializedOperation<T>): BatchedOperation<T> {
    if (opBatchOrJSON instanceof BatchedOperation) {
      /**
       * Every batch should have at least one operation
       */
      const batch = new BatchedOperation(Operation.from(opBatchOrJSON.operations[0]));

      opBatchOrJSON.operations.slice(1)
        .forEach((op) => {
          /**
           * Deep clone operation to the new batch
           */
          batch.add(Operation.from(op));
        });

      return batch;
    } else {
      const batch = new BatchedOperation<T>(Operation.from(opBatchOrJSON));

      return batch;
    }
  }

  /**
   * Adds an operation to the batch
   * Make sure, that operation could be added to the batch
   * @param op - operation to add
   */
  public add(op: Operation<T> | Operation<OperationType.Neutral>): void {
    this.operations.push(op);
  }

  /**
   * Method that inverses all of the operations in the batch
   * @returns new batch with inversed operations
   */
  public inverse(): BatchedOperation<InvertedOperationType<T>> {
    const lastOp = this.operations[this.operations.length - 1];

    /**
     * Every batch should have at least one operation
     */
    const newBatchedOperation = new BatchedOperation<InvertedOperationType<T>>(lastOp.inverse());

    this.operations.toReversed().slice(1)
      .map(op => newBatchedOperation.add(op.inverse()));

    return newBatchedOperation;
  }

  /**
   * True if none of the operations in the batch changes the document
   */
  public override get isNeutral(): boolean {
    return this.operations.every(op => op.isNeutral);
  }

  /**
   * Method that transforms all of the operations in the batch against another operation
   *
   * Every operation of the batch applies to the document after the previous ones, so the other operation is carried through the batch:
   * each operation is transformed against it as it looks in the document this operation applies to
   * @param againstOp - operation to transform against
   * @param againstIsLater - order of the operations: false if againstOp comes before the batch, true if it comes after
   * @returns new batch with transformed operations
   */
  public transform<K extends OperationType>(againstOp: Operation<K> | Operation<OperationType.Neutral>, againstIsLater = false): BatchedOperation<T | OperationType.Neutral> {
    const transformed: Operation[] = [];
    let carriedOp: Operation = againstOp as Operation;

    this.operations.forEach((op) => {
      const result = op.transform(carriedOp, againstIsLater) as Operation;

      /**
       * An operation can be split, batches are kept flat
       */
      transformed.push(...(result instanceof BatchedOperation ? result.operations : [result]) as Operation[]);

      carriedOp = carriedOp.transform(op, !againstIsLater);
    });

    const newBatchedOperation = new BatchedOperation(transformed[0]);

    transformed.slice(1).forEach(op => newBatchedOperation.add(op));

    return newBatchedOperation as BatchedOperation<T | OperationType.Neutral>;
  }

  /**
   * Checks if operation can be added to the batch
   *
   * Only text operations with the same type (Insert/Delete) on the same block and data key could be added
   * @param op - operation to check
   */
  public canAdd(op: Operation): boolean {
    /**
     * Can't add to batch insertion or deletion of several characters
     */
    if (typeof op.data.payload === 'string' && op.data.payload?.length > 1) {
      return false;
    }

    const lastOp = this.operations[this.operations.length - 1];

    if (lastOp === undefined) {
      return true;
    }

    /**
     * @todo - implement other index types
     */
    if (!(op.index instanceof TextIndex) || !(lastOp.index instanceof TextIndex)) {
      return false;
    }

    const opTextIndex = op.index;
    const lastOpTextIndex = lastOp.index;

    if (op.type === OperationType.Modify || lastOp.type === OperationType.Modify) {
      return false;
    }

    if (op.type !== lastOp.type) {
      return false;
    }

    if (opTextIndex.blockIndex !== lastOpTextIndex.blockIndex || opTextIndex.dataKey !== lastOpTextIndex.dataKey) {
      return false;
    }

    if (op.type === OperationType.Insert) {
      /**
       * For Insert operations, each character is appended sequentially:
       * [0,0], [1,1], [2,2] ...
       */
      return opTextIndex.textRange![0] === lastOpTextIndex.textRange![1] + 1;
    }

    /**
     * For Delete operations two consecutive patterns are allowed:
     * - Backspace: each deletion decrements the position: [3,3], [2,2], [1,1] ...
     * - Forward delete: the position stays the same after each deletion: [0,0], [0,0] ...
     */
    return opTextIndex.textRange![0] === lastOpTextIndex.textRange![0] - 1
      || opTextIndex.textRange![0] === lastOpTextIndex.textRange![0];
  }
}
