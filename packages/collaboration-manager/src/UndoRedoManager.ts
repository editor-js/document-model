import type { Operation } from './Operation.js';

/**
 * Manages undo and redo operations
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
   * Returns operation to undo (if any)
   */
  public undo(): Operation | undefined {
    const operation = this.#undoStack.pop();

    if (operation === undefined) {
      return;
    }

    const invertedOperation = operation.inverse();

    this.#redoStack.push(invertedOperation);

    return invertedOperation;
  }

  /**
   * Returns operation to redo (if any)
   */
  public redo(): Operation | undefined {
    const operation = this.#redoStack.pop();

    if (operation === undefined) {
      return;
    }

    const invertedOperation = operation.inverse();

    this.#undoStack.push(invertedOperation);

    return invertedOperation;
  }

  /**
   * Put operation to undo stack and clear redo stack
   * @param operation - operation to put
   */
  public put(operation: Operation): void {
    this.#undoStack.push(operation);
    this.#redoStack = [];
  }

  /**
   * Transforms undo and redo stacks
   * @param operation - remote operation which has been applied to the current document
   */
  public transformStacks(operation: Operation): void {
    this.#undoStack = this.transformStack(operation, this.#undoStack);
    this.#redoStack = this.transformStack(operation, this.#redoStack);
  }

  /**
   * Transforms passed operations stack against the operation
   *
   * Only the newest entry leads to the document the operation applies to, older ones lead to documents before it. So the stack is processed from
   * the newest entry to the oldest, and the operation is carried back past each entry through its inverse.
   *
   * The operation counts as later than every entry, so undo and redo never overwrite what a collaborator has changed since.
   * Entries which have nothing to undo anymore are dropped.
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
      const isAlreadyInserted = inverted.insertsSameBlock(carriedOperation);
      const rebased = inverted.transform(carriedOperation, !isAlreadyInserted);

      if (!rebased.isNeutral) {
        transformed.push(rebased.inverse());
      }

      carriedOperation = carriedOperation.transform(inverted, isAlreadyInserted);
    }

    return transformed.reverse();
  }
}
