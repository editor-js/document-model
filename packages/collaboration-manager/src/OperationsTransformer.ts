import { BlockIndex, DataIndex, PluginDataIndex, TextIndex } from '@editorjs/sdk';
import type { TextRange } from '@editorjs/sdk';
import type { InsertOrDeleteOperationData, ModifyOperationData } from './Operation.js';
import { BatchedOperation, Operation, OperationType } from './Operation.js';

/**
 * Class that transforms operation against another operation
 */
export class OperationsTransformer {
  /**
   * Method that transforms operation against another operation
   * @param operation - operation to be transformed
   * @param againstOp - operation against which the current operation should be transformed
   * @param againstIsLater - true if againstOp comes after the current operation, false if it comes before
   * @returns new operation
   */
  public transform<T extends OperationType>(operation: Operation<T>, againstOp: Operation<OperationType>, againstIsLater = false): Operation<T> | Operation<OperationType.Neutral> {
    /**
     * Do not transform operations if they are on different documents
     */
    if (operation.index.documentId !== againstOp.index.documentId) {
      return Operation.from(operation);
    }

    /**
     * Throw unsupported operation type error if operation type is not supported
     */
    if (!Object.values(OperationType).includes(againstOp.type) || !Object.values(OperationType).includes(operation.type)) {
      throw new Error('Unsupported operation type');
    }

    /**
     * Neutral operations change nothing, whatever they point to
     */
    if (operation.isNeutral || againstOp.isNeutral) {
      return Operation.from(operation);
    }

    return this.#applyTransformation<T>(operation, againstOp, againstIsLater);
  }

  /**
   * Method that returns new operation based on the type of againstOp index
   * Cases:
   * 1. Against operation is a block operation and current operation is also a block operation
   * - check if againstOp affects current operation, update operation's block index
   *
   * 2. Against operation is a block operation and current operation is a text operation
   * - same as above, check if againstOp affects current operation and update operation's block index
   *
   * 3. Against operation is a text operation and current operation is a block operation
   * - text operation does not afftect block operation - so return copy of current operation
   *
   * 4. Against operation is a text operation and current operation is also a text operation
   * - check if againstOp affects current operation and update operation's text index
   * @param operation - operation to be transformed
   * @param againstOp - operation against which the current operation should be transformed
   * @param againstIsLater - true if againstOp comes after the current operation, false if it comes before
   * @returns new operation
   */
  #applyTransformation<T extends OperationType>(operation: Operation<T>, againstOp: Operation<OperationType>, againstIsLater: boolean): Operation<T> | Operation<OperationType.Neutral> {
    const againstIndex = againstOp.index;

    switch (true) {
      case (againstIndex instanceof BlockIndex):
        return this.#transformAgainstBlockOperation(operation, againstOp, againstIsLater);

      case (againstIndex instanceof TextIndex):
        return this.#transformAgainstTextOperation(operation, againstOp, againstIsLater);

      case (againstIndex instanceof DataIndex):
        return this.#transformAgainstDataOperation(operation, againstOp, againstIsLater);

      case (againstIndex instanceof PluginDataIndex):
        return this.#transformAgainstPluginDataOperation(operation, againstOp, againstIsLater);

      default:
        throw new Error('Unsupported index type');
    }
  }

  /**
   * Method that transforms operation against block operation
   *
   * Cases:
   * 1. Against operation is an Insert operation
   * - Increase block index of the current operation
   * - Two Inserts at the same index: the later one shifts, so the current operation keeps its index if againstOp is later
   * - Two Inserts of the same block: only the earlier one should survive, see #transformAgainstSameBlockInsert
   *
   * 2. Against operation is a Delete operation
   * - Against operation deleted a block before the current operation
   * - Decrease block index of the current operation
   * - Against operation deleted exactly the block of the current operation
   * - Return Neutral operation, except for an Insert: the inserted block doesn't belong to the deleted one, so return copy of the current operation
   *
   * 3. Against operation is a Modify operation
   * - Modify operations do not affect any operations so return copy of the current operation
   * @param operation - Operation to be transformed
   * @param againstOp - Operation against which the current operation should be transformed
   * @param againstIsLater - true if againstOp comes after the current operation, false if it comes before
   * @returns new operation
   */
  #transformAgainstBlockOperation<T extends OperationType>(operation: Operation<T>, againstOp: Operation<OperationType>, againstIsLater: boolean): Operation<T> | Operation<OperationType.Neutral> {
    const opIndex = operation.index as { blockIndex?: number };
    const againstBlockIndex = (againstOp.index as BlockIndex).blockIndex;

    /**
     * If current operation has no block index, return copy of the current operation
     */
    if (opIndex.blockIndex === undefined) {
      return Operation.from(operation);
    }

    /**
     * Indexes don't matter here, the block can be inserted only once
     */
    if (operation.insertsSameBlock(againstOp)) {
      return this.#transformAgainstSameBlockInsert(operation, againstOp, againstIsLater);
    }

    /**
     * Check that againstOp affects current operation
     */
    if (againstBlockIndex > opIndex.blockIndex) {
      return Operation.from(operation);
    }

    const isInsertAtSameIndex = operation.index instanceof BlockIndex
      && operation.type === OperationType.Insert
      && againstBlockIndex === opIndex.blockIndex;

    switch (againstOp.type) {
      /**
       * Cover case 1
       */
      case OperationType.Insert: {
        const newOp = Operation.from(operation);

        if (isInsertAtSameIndex && againstIsLater) {
          return newOp;
        }

        newOp.index = operation.index.withBlockIndex(opIndex.blockIndex + 1);

        return newOp;
      }

      /**
       * Cover case 2
       */
      case OperationType.Delete: {
        if (isInsertAtSameIndex) {
          return Operation.from(operation);
        }

        if (againstBlockIndex === opIndex.blockIndex) {
          return this.#createNeutral(operation);
        }

        const newOp = Operation.from(operation);

        newOp.index = operation.index.withBlockIndex(opIndex.blockIndex - 1);

        return newOp;
      }

      /**
       * Cover case 3
       */
      default:
        return Operation.from(operation);
    }
  }

  /**
   * Method that transforms block insert operation against an insert of the same block
   *
   * The earlier one wins, because the later one is the only one the server can still cancel
   *
   * Cases:
   * 1. Against operation is earlier
   * - The block is already in the document, so return Neutral operation
   *
   * 2. Against operation is later, but both insert the same data at the same index
   * - There is nothing to change, so return Neutral operation
   *
   * 3. Against operation is later, and the index or the data differ
   * - Return a batch, which removes the block inserted by againstOp and inserts the block of the operation
   * @param operation - Operation to be transformed
   * @param againstOp - Insert operation of the same block
   * @param againstIsLater - true if againstOp comes after the current operation, false if it comes before
   * @returns new operation
   */
  #transformAgainstSameBlockInsert<T extends OperationType>(operation: Operation<T>, againstOp: Operation<OperationType>, againstIsLater: boolean): Operation<T> | Operation<OperationType.Neutral> {
    const isSameResult = (operation.index as BlockIndex).blockIndex === (againstOp.index as BlockIndex).blockIndex
      && JSON.stringify(operation.data.payload) === JSON.stringify(againstOp.data.payload);

    /**
     * Cover cases 1 and 2
     */
    if (!againstIsLater || isSameResult) {
      return this.#createNeutral(operation);
    }

    /**
     * Cover case 3
     */
    const batch = new BatchedOperation(new Operation<OperationType>(
      OperationType.Delete,
      againstOp.index.clone(),
      { ...againstOp.data },
      operation.userId,
      operation.rev
    ));

    batch.add(Operation.from(operation));

    return batch as Operation as Operation<T>;
  }

  /**
   * Method that transforms operation against text operation
   *
   * Cases:
   * 1. Current operation is not a text operation, or it is on a different input
   * - Text operation can't affect it so return copy of the current one
   *
   * 2. Current operation is a text operation on the same input
   * - Against operation is Insert, Delete or Modify — transform against it by the rules of its type
   * @param operation - Operation to be transformed
   * @param againstOp - Operation against which the current operation should be transformed
   * @param againstIsLater - true if againstOp comes after the current operation, false if it comes before
   * @returns new operation
   */
  #transformAgainstTextOperation<T extends OperationType>(operation: Operation<T>, againstOp: Operation<OperationType>, againstIsLater: boolean): Operation<T> | Operation<OperationType.Neutral> {
    const index = operation.index;
    const againstIndex = againstOp.index as TextIndex;

    /**
     * Cover case 1
     */
    if (!(index instanceof TextIndex) || index.dataKey !== againstIndex.dataKey || index.blockIndex !== againstIndex.blockIndex) {
      return Operation.from(operation);
    }

    /**
     * Cover case 2
     */
    switch (againstOp.type) {
      case OperationType.Insert:
        return this.#transformAgainstTextInsert(operation, againstOp, againstIsLater);

      case OperationType.Delete:
        return this.#transformAgainstTextDelete(operation, againstOp);

      case OperationType.Modify:
        return this.#transformAgainstTextModify(operation, againstOp, againstIsLater);

      default:
        return Operation.from(operation);
    }
  }

  /**
   * Method that transforms operation against a plugin data operation
   *
   * Cases, mirroring #transformAgainstDataOperation: a plugin data operation modifies one key of
   * one plugin's per-block data, so it can only ever conflict with another write to that same
   * key, and can never shift an operation's position.
   * 1. Operation is not a plugin data operation
   * - Return copy of the current operation
   * 2. Operation describes a different block, plugin or key
   * - Return copy of the current operation, the two values are independent
   * 3. Operation describes the same value
   * - Only the later write should survive, so return Neutral operation if againstOp is later
   * @param operation - Operation to be transformed
   * @param againstOp - Operation against which the current operation should be transformed
   * @param againstIsLater - true if againstOp comes after the current operation, false if it comes before
   * @returns new transformed operation
   */
  #transformAgainstPluginDataOperation<T extends OperationType>(operation: Operation<T>, againstOp: Operation<OperationType>, againstIsLater: boolean): Operation<T> | Operation<OperationType.Neutral> {
    const index = operation.index;

    // Cover case 1
    if (!(index instanceof PluginDataIndex)) {
      return Operation.from(operation);
    }

    const againstIndex = againstOp.index as PluginDataIndex;

    // Cover case 2
    if (
      index.blockIndex !== againstIndex.blockIndex
      || index.pluginName !== againstIndex.pluginName
      || index.pluginKey !== againstIndex.pluginKey
    ) {
      return Operation.from(operation);
    }

    // Cover case 3
    if (againstIsLater) {
      return this.#createNeutral(operation);
    }

    return Operation.from(operation);
  }

  /**
   * Method that transforms operation against data (value) operation
   *
   * Cases:
   * 1. Operation is not a data operation
   * - Return copy of the current operation, text and block operations are not affected by data operations
   * 2. Operation that change different data keys or different block index
   * - Return copy of the current operation
   * 3. Operation that change the same data key and block index
   * - Only the later write should survive, so return Neutral operation if againstOp is later, and copy of the current operation otherwise
   * @param operation - Operation to be transformed
   * @param againstOp - Operation against which the current operation should be transformed
   * @param againstIsLater - true if againstOp comes after the current operation, false if it comes before
   * @returns new transformedoperation
   */
  #transformAgainstDataOperation<T extends OperationType>(operation: Operation<T>, againstOp: Operation<OperationType>, againstIsLater: boolean): Operation<T> | Operation<OperationType.Neutral> {
    const index = operation.index;

    // Cover case 1
    if (!(index instanceof DataIndex)) {
      return Operation.from(operation);
    }

    const againstDataIndex = againstOp.index as DataIndex;

    // Cover case 2
    if (index.blockIndex !== againstDataIndex.blockIndex || index.dataKey !== againstDataIndex.dataKey) {
      return Operation.from(operation);
    }

    // Cover case 3.1
    if (againstIsLater) {
      return this.#createNeutral(operation);
    }

    // Cover case 3.2
    return Operation.from(operation);
  }

  /**
   * Method that transforms operation against text insert operation
   *
   * Cases:
   * 1. Operation is an Insert operation
   * - Only start positions are compared: the text of the operation isn't in the document yet, so its range means nothing for the againstOp
   * - againstOp inserts before the operation — move the operation to the right by amount of inserted characters
   * - againstOp inserts after the operation — return copy of the operation
   * - Both insert at the same position — text of the later one goes second
   *
   * For non-insert operations:
   * 2. Text is inserted at the end of the operation range or after it
   * - Return copy of the operation
   *
   * 3. Text is inserted at the start of the operation range or before it
   * - Move text range of the operation to the right by amount of inserted characters
   *
   * 4. Text is inserted inside of the operation range
   * - Move right bound of the operation to the right by amount of inserted characters to include the inserted text
   * - Payload of a Delete operation is the text it removes, so add the inserted text to it
   * @param operation - Operation to be transformed
   * @param againstOp - Operation against which the current operation should be transformed
   * @param againstIsLater - true if againstOp comes after the current operation, false if it comes before
   * @returns new operation
   */
  #transformAgainstTextInsert<T extends OperationType>(operation: Operation<T>, againstOp: Operation<OperationType>, againstIsLater: boolean): Operation<T> | Operation<OperationType.Neutral> {
    const newOp = Operation.from(operation);

    const index = operation.index as TextIndex;
    const [start, end] = index.textRange!;

    const insertedText = (againstOp.data as InsertOrDeleteOperationData<string>).payload as string;
    const [position] = (againstOp.index as TextIndex).textRange!;

    const shiftedIndex = index.withTextRange([start + insertedText.length, end + insertedText.length]);

    /**
     * Cover case 1
     */
    if (operation.type === OperationType.Insert) {
      if (position < start || (position === start && !againstIsLater)) {
        newOp.index = shiftedIndex;
      }

      return newOp;
    }

    /**
     * Cover case 2
     */
    if (position >= end) {
      return newOp;
    }

    /**
     * Cover case 3
     */
    if (position <= start) {
      newOp.index = shiftedIndex;

      return newOp;
    }

    /**
     * Cover case 4
     */
    newOp.index = index.withTextRange([start, end + insertedText.length]);

    if (operation.type === OperationType.Delete) {
      const deletedText = operation.data.payload as string;

      newOp.data.payload = deletedText.slice(0, position - start) + insertedText + deletedText.slice(position - start);
    }

    return newOp;
  }

  /**
   * Method that transforms operation against text delete operation
   *
   * Cases:
   * 1. Operation is an Insert operation
   * - Only its start position is compared with the deleted range: the text of the operation isn't in the document yet, so it is never trimmed
   * - At the start of the deleted range or before it — return copy of the operation
   * - At the end of the deleted range or after it — move the operation to the left by amount of deleted characters
   * - Inside of the deleted range — return Neutral operation, the deleted range includes the inserted text
   *
   * For non-insert operations:
   * 2. Deleted range is fully on the right of the operation
   * - Return copy of the operation
   *
   * 3. Deleted range is fully on the left of the operation
   * - Move text range of the operation to the left by amount of deleted characters
   *
   * 4. Deleted range fully covers the operation text range
   * - Return Neutral operation
   *
   * 5. Deleted range covers part of the operation text range
   * - Remove the deleted part from the range
   * - Payload of a Delete operation is the text it removes, so remove the deleted part from it
   * @param operation - Operation to be transformed
   * @param againstOp - Operation against which the current operation should be transformed
   * @returns new operation
   */
  #transformAgainstTextDelete<T extends OperationType>(operation: Operation<T>, againstOp: Operation<OperationType>): Operation<T> | Operation<OperationType.Neutral> {
    const newOp = Operation.from(operation);

    const index = operation.index as TextIndex;
    const [start, end] = index.textRange!;

    const deletedAmount = (againstOp.data as InsertOrDeleteOperationData).payload.length;
    const [deletedStart, deletedEnd] = (againstOp.index as TextIndex).textRange!;

    const shiftedIndex = index.withTextRange([start - deletedAmount, end - deletedAmount]);

    /**
     * Cover case 1
     */
    if (operation.type === OperationType.Insert) {
      if (start <= deletedStart) {
        return newOp;
      }

      if (start < deletedEnd) {
        return this.#createNeutral(operation);
      }

      newOp.index = shiftedIndex;

      return newOp;
    }

    /**
     * Cover case 2
     */
    if (deletedStart >= end) {
      return newOp;
    }

    /**
     * Cover case 3
     */
    if (deletedEnd <= start) {
      newOp.index = shiftedIndex;

      return newOp;
    }

    /**
     * Cover case 4
     */
    if (deletedStart <= start && deletedEnd >= end) {
      return this.#createNeutral(operation);
    }

    /**
     * Cover case 5
     */
    const removedFrom = Math.max(start, deletedStart);
    const removedTo = Math.min(end, deletedEnd);
    const newStart = Math.min(start, deletedStart);

    newOp.index = index.withTextRange([newStart, newStart + (end - start) - (removedTo - removedFrom)]);

    if (operation.type === OperationType.Delete) {
      const deletedText = operation.data.payload as string;

      newOp.data.payload = deletedText.slice(0, removedFrom - start) + deletedText.slice(removedTo - start);
    }

    return newOp;
  }

  /**
   * Method that transforms operation against text modify (formatting) operation
   *
   * A character has only one format of each inline tool, so formatting operations of the same tool conflict where their ranges overlap,
   * and the later one wins there
   *
   * Cases:
   * 1. Operation is not a Modify operation, is of a different tool, does not overlap with againstOp, or comes after it
   * - Return copy of the current operation
   *
   * 2. Operation comes before againstOp
   * - Remove the overlapping part from the range of the operation
   * - Return Neutral operation if nothing is left
   * - Return a batch of two operations if againstOp is strictly inside of the range
   * @param operation - Operation to be transformed
   * @param againstOp - Operation against which the current operation should be transformed
   * @param againstIsLater - true if againstOp comes after the current operation, false if it comes before
   * @returns new operation
   */
  #transformAgainstTextModify<T extends OperationType>(operation: Operation<T>, againstOp: Operation<OperationType>, againstIsLater: boolean): Operation<T> | Operation<OperationType.Neutral> {
    const index = operation.index as TextIndex;
    const [start, end] = index.textRange!;
    const [againstStart, againstEnd] = (againstOp.index as TextIndex).textRange!;

    /**
     * Cover case 1
     */
    if (
      !againstIsLater
      || operation.type !== OperationType.Modify
      || this.#getInlineTool(operation) !== this.#getInlineTool(againstOp)
      || againstStart >= end
      || againstEnd <= start
    ) {
      return Operation.from(operation);
    }

    /**
     * Cover case 2
     */
    const ranges: TextRange[] = [[start, againstStart], [againstEnd, end]];
    const [firstPart, secondPart] = ranges
      .filter(([partStart, partEnd]) => partStart < partEnd)
      .map((range) => {
        const part = Operation.from(operation);

        part.index = index.withTextRange(range);

        return part;
      });

    if (firstPart === undefined) {
      return this.#createNeutral(operation);
    }

    if (secondPart === undefined) {
      return firstPart;
    }

    const batch = new BatchedOperation<T>(firstPart);

    batch.add(secondPart);

    return batch;
  }

  /**
   * Returns name of the inline tool a formatting operation applies or removes
   * @param operation - text Modify operation
   */
  #getInlineTool(operation: Operation): string | undefined {
    const { payload, prevPayload } = operation.data as ModifyOperationData<{ tool: string }>;

    return (payload ?? prevPayload)?.tool;
  }

  /**
   * Returns Neutral operation to replace the passed one
   * @param operation - operation which has nothing to change anymore
   */
  #createNeutral(operation: Operation): Operation<OperationType.Neutral> {
    return new Operation(OperationType.Neutral, operation.index.clone(), { payload: [] }, operation.userId, operation.rev);
  }
}
