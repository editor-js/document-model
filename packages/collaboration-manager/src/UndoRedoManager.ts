import { BlockIndex, DataIndex, isArrayPosition, TextIndex } from '@editorjs/sdk';
import { BatchedOperation } from './BatchedOperation.js';
import { Operation, OperationType } from './Operation.js';

/**
 * Time without local changes after which the current batch becomes an undo step
 */
const DEBOUNCE_TIMEOUT = 500;

/**
 * Records local changes as steps, undoes and redoes them, and keeps them up to date with remote changes
 */
export class UndoRedoManager {
  /**
   * Local stack of operations to undo
   */
  #undoStack: Operation[] = [];

  /**
   * Local stack of operations to redo
   */
  #redoStack: Operation[] = [];

  /**
   * Local changes which will become one step
   */
  #currentBatch: BatchedOperation | null = null;

  /**
   * Timer to put the current batch to the undo stack after a delay
   */
  #debounceTimer?: ReturnType<typeof setTimeout>;

  /**
   * True while a step is being undone or redone. Changes made meanwhile are already on the opposite stack, so they aren't recorded
   */
  #isReplaying = false;

  /**
   * Operation of that step which is being applied at the moment
   */
  #replayedOperation: Operation | undefined;

  /**
   * Undoes the last step (if any)
   * @param apply - applies an operation of the step to the document. Changes it makes have to be passed to record(), as any other local change
   */
  public undo(apply: (operation: Operation) => void): void {
    this.#putBatch();
    this.#replay(this.#undoStack, this.#redoStack, apply);
  }

  /**
   * Redoes the last undone step (if any)
   * @param apply - applies an operation of the step to the document. Changes it makes have to be passed to record(), as any other local change
   */
  public redo(apply: (operation: Operation) => void): void {
    this.#putBatch();
    this.#replay(this.#redoStack, this.#undoStack, apply);
  }

  /**
   * Records a local change which has been applied to the document. Changes which follow each other quickly become one step
   * @param operation - operation which makes the change
   */
  public record(operation: Operation): void {
    if (this.#isReplaying) {
      this.#updateReplayedData(operation);

      return;
    }

    if (this.#currentBatch?.canAdd(operation) === true) {
      this.#currentBatch.add(operation);
    } else {
      this.#putBatch();
      this.#currentBatch = new BatchedOperation(operation);
    }

    clearTimeout(this.#debounceTimer);
    this.#debounceTimer = setTimeout(() => this.#putBatch(), DEBOUNCE_TIMEOUT);
  }

  /**
   * Put operation to undo stack as a separate step and clear redo stack
   * @param operation - operation to put
   */
  public put(operation: Operation): void {
    this.#undoStack.push(operation);
    this.#redoStack = [];
  }

  /**
   * Transforms undo and redo stacks
   * @param operation - change of another user: an operation about to be applied, or a change already made to the document directly
   */
  public transformStacks(operation: Operation): void {
    this.#putBatch();
    this.#undoStack = this.transformStack(operation, this.#undoStack);
    this.#redoStack = this.transformStack(operation, this.#redoStack);
  }

  /**
   * Stops the timer, so nothing happens after the manager isn't needed anymore
   */
  public destroy(): void {
    clearTimeout(this.#debounceTimer);
  }

  /**
   * Puts the current batch (if any) to the undo stack
   */
  #putBatch(): void {
    if (this.#currentBatch !== null) {
      this.put(this.#currentBatch);
      this.#currentBatch = null;
    }
  }

  /**
   * Moves the last step from one stack to the other, and applies its inverse
   * @param from - stack to take the step from
   * @param to - opposite stack
   * @param apply - applies an operation to the document
   */
  #replay(from: Operation[], to: Operation[], apply: (operation: Operation) => void): void {
    const step = from.pop()?.inverse();

    if (step === undefined) {
      return;
    }

    to.push(step);
    this.#isReplaying = true;

    try {
      for (const operation of step instanceof BatchedOperation ? step.operations : [step]) {
        this.#replayedOperation = operation;
        apply(operation);
      }
    } finally {
      this.#isReplaying = false;
      this.#replayedOperation = undefined;
    }
  }

  /**
   * Keeps what an undone or redone step has actually removed. A collaborator could have changed it since it was recorded, and other steps
   * have been transformed against these changes, so the opposite step has to restore it with them.
   *
   * The operation being applied is the same object the opposite stack holds
   * @param operation - local change made while the step is being applied
   */
  #updateReplayedData({ type, index, data }: Operation): void {
    const replayed = this.#replayedOperation;

    /**
     * Text is removed by its range, so the operation already holds what is there
     */
    if (type !== OperationType.Delete || !(index instanceof BlockIndex || index instanceof DataIndex)
      || replayed?.type !== type || replayed.index.serialize() !== index.serialize()) {
      return;
    }

    replayed.data = data;

    /**
     * A listener can remove what has moved to the same index, and it isn't a part of the step
     */
    this.#replayedOperation = undefined;
  }

  /**
   * Transforms passed operations stack against the operation
   *
   * Only the newest entry leads to the document the operation applies to, older ones lead to documents before it. So the stack is processed from
   * the newest entry to the oldest, and the operation is carried back past each entry through its inverse.
   *
   * The operation counts as later than every entry, so undo and redo never overwrite what a collaborator has changed since.
   * Entries which have nothing to undo anymore are dropped, and so are the ones which would put data over what the collaborator has done.
   *
   * The only exception is a block which both the entry and the operation insert. The earlier Insert wins there, and the collaborator's one is
   * already in the document, so it counts as the earlier one
   * @param operation - operation to transform against
   * @param stack - stack to transform
   * @returns - new transformed list of operations
   */
  private transformStack(operation: Operation, stack: Operation[]): Operation[] {
    const transformed: Operation[] = [];
    let carriedOperation = operation;

    for (const entry of stack.toReversed()) {
      /**
       * The operation is entirely inside of what newer entries have added, so it doesn't exist for this one
       */
      if (carriedOperation.isNeutral) {
        transformed.push(entry);

        continue;
      }

      const inverted = entry.inverse();
      const superseding = this.#getSuperseding(inverted, carriedOperation);

      if (superseding !== undefined) {
        carriedOperation = superseding;

        continue;
      }

      const isAlreadyInserted = inverted.insertsSameBlock(carriedOperation);
      const rebased = inverted.transform(carriedOperation, !isAlreadyInserted);

      if (!rebased.isNeutral) {
        transformed.push(rebased.inverse());
      }

      carriedOperation = carriedOperation.transform(inverted, isAlreadyInserted);
    }

    return transformed.reverse();
  }

  /**
   * Checks if an operation has changed or deleted what an entry is about to write, though the entry would win if they were
   * concurrent. By transform rules, a write wins over a Delete at its key and over anything inside of it. That is right when users don't see
   * the changes of each other. But the entry is older: writing its data would overwrite the collaborator's change, or bring back what they deleted.
   *
   * Array elements aren't affected: their operations act on positions, so the transform rules are enough
   * @param inverted - operation which undoes or redoes the entry
   * @param operation - later operation of a collaborator
   * @returns operation to transform older entries against, or undefined if the entry is not superseded
   */
  #getSuperseding(inverted: Operation, operation: Operation): Operation | undefined {
    const { index } = inverted;
    const { index: againstIndex } = operation;

    if (!(index instanceof DataIndex) || !(againstIndex instanceof DataIndex || againstIndex instanceof TextIndex)
      || index.blockIndex !== againstIndex.blockIndex || isArrayPosition(index.dataKey)) {
      return undefined;
    }

    const isSameKey = index.dataKey === againstIndex.dataKey;

    /**
     * The key stays deleted, so older entries can't write to it either. An entry which has created the key is dropped too, there is nothing to delete
     */
    if (isSameKey && operation.type === OperationType.Delete && againstIndex instanceof DataIndex) {
      return operation;
    }

    const isInside = String(againstIndex.dataKey).startsWith(`${index.dataKey}.`) || (isSameKey && againstIndex instanceof TextIndex);

    /**
     * Undoing the creation of a key removes everything in it. But a key created with no data counts as missing, so it's the collaborator who has
     * created what is there now
     */
    const removesOwnData = inverted.type === OperationType.Delete && (inverted.data.payload as ArrayLike<unknown>).length > 0;

    if (!isInside || removesOwnData) {
      return undefined;
    }

    /**
     * The data the entry has changed is gone for good, and the collaborator has created other data at its key. For older entries it is the same
     * as if the collaborator had written the whole key. What they have written doesn't matter, but an Insert without data wouldn't count as a write
     */
    return new Operation(OperationType.Insert, index, { payload: [null] }, operation.userId, operation.rev);
  }
}
