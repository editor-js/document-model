import { BlockIndex, createDataKey, DataIndex, isArrayPosition, isAtOrInside, PluginDataIndex, TextIndex } from '@editorjs/sdk';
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
   *
   * 5. Against operation is a data operation and current operation is a data or a text operation
   * - check if againstOp affects current operation, update operation's data key or cancel the operation
   * @param operation - operation to be transformed
   * @param againstOp - operation against which the current operation should be transformed
   * @param againstIsLater - true if againstOp comes after the current operation, false if it comes before
   * @returns new operation
   */
  #applyTransformation<T extends OperationType>(operation: Operation<T>, againstOp: Operation<OperationType>, againstIsLater: boolean): Operation<T> | Operation<OperationType.Neutral> {
    const againstIndex = againstOp.index;

    if (this.#isEmptyInsertOverData(operation, againstOp)) {
      return this.#createNeutral(operation);
    }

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
   * Cases: a plugin data operation modifies one key of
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
   * Checks if the operation inserts a node without data outside of an array, as creating a key without data does.
   * Such a key counts as missing, so the operation has nothing to win a conflict with
   * @param operation - operation to check
   */
  #isEmptyInsert(operation: Operation<OperationType>): boolean {
    const { type, index, data } = operation;

    return type === OperationType.Insert
      && index instanceof DataIndex
      && !isArrayPosition(index.dataKey)
      && (data as InsertOrDeleteOperationData).payload.length === 0;
  }

  /**
   * Checks if the operation inserts a node without data at a key where againstOp has written something, or inside of which it has.
   * The order doesn't matter: the empty node would erase the data
   * @param operation - Operation to be transformed
   * @param againstOp - Operation against which the current operation should be transformed
   */
  #isEmptyInsertOverData(operation: Operation<OperationType>, againstOp: Operation<OperationType>): boolean {
    const { index: againstIndex } = againstOp;

    if (!this.#isEmptyInsert(operation) || !(againstIndex instanceof DataIndex || againstIndex instanceof TextIndex)) {
      return false;
    }

    const index = operation.index as DataIndex;
    const isWrite = againstIndex instanceof TextIndex || (againstOp.type !== OperationType.Delete && !this.#isEmptyInsert(againstOp));

    return isWrite && index.blockIndex === againstIndex.blockIndex && isAtOrInside(String(againstIndex.dataKey), String(index.dataKey));
  }

  /**
   * Method that transforms operation against data operation
   *
   * Cases:
   * 1. Operation is not a data or text operation, or it is in another block
   * - Return copy of the current operation, block and plugin data operations are not affected by data operations
   *
   * 2. Against operation inserts or deletes an array element
   * - It acts on positions, so keys of operations in the same array can shift
   *
   * 3. Against operation inserts or deletes an object member, or modifies a value
   * - It acts on what the key holds, so it conflicts with operations at the same key and under it
   * @param operation - Operation to be transformed
   * @param againstOp - Operation against which the current operation should be transformed
   * @param againstIsLater - true if againstOp comes after the current operation, false if it comes before
   * @returns new transformed operation
   */
  #transformAgainstDataOperation<T extends OperationType>(operation: Operation<T>, againstOp: Operation<OperationType>, againstIsLater: boolean): Operation<T> | Operation<OperationType.Neutral> {
    const { index } = operation;
    const againstIndex = againstOp.index as DataIndex;

    /**
     * Cover case 1
     */
    if (!(index instanceof DataIndex || index instanceof TextIndex) || index.blockIndex !== againstIndex.blockIndex) {
      return Operation.from(operation);
    }

    /**
     * Cover case 2
     */
    if (againstOp.type !== OperationType.Modify && isArrayPosition(againstIndex.dataKey)) {
      return this.#transformAgainstArrayElement(operation, againstOp, againstIsLater);
    }

    /**
     * Cover case 3
     */
    return this.#transformAgainstDataAtKey(operation, againstOp, againstIsLater);
  }

  /**
   * Method that transforms data or text operation against inserting or deleting an array element in the same block
   *
   * Cases:
   * 1. Operation is outside of the array, or in an element before the againstOp one
   * - Return copy of the current operation
   *
   * 2. Both operations insert an element at the same position
   * - The later one shifts, so the current operation keeps its position if againstOp is later
   *
   * 3. Against operation is an Insert operation
   * - Move the current operation to the next element, including one at the same position: its element has moved
   *
   * 4. Against operation is a Delete operation
   * - Operation is in the deleted element — return Neutral operation, except for an Insert at the same position: the inserted element doesn't
   * belong to the deleted one, so return copy of the current operation
   * - Operation is in an element after the deleted one — move it to the previous element
   * @param operation - Operation to be transformed
   * @param againstOp - Insert or Delete operation at a position of an array
   * @param againstIsLater - true if againstOp comes after the current operation, false if it comes before
   * @returns new transformed operation
   */
  #transformAgainstArrayElement<T extends OperationType>(operation: Operation<T>, againstOp: Operation<OperationType>, againstIsLater: boolean): Operation<T> | Operation<OperationType.Neutral> {
    const index = operation.index as DataIndex | TextIndex;
    const segments = String(index.dataKey).split('.');
    const arrayKey = String((againstOp.index as DataIndex).dataKey).split('.');
    const againstPosition = Number(arrayKey.pop());

    const isInArray = segments.length > arrayKey.length
      && arrayKey.every((segment, i) => segment === segments[i])
      && isArrayPosition(segments[arrayKey.length]);
    const position = Number(segments[arrayKey.length]);

    /**
     * Cover case 1
     */
    if (!isInArray || position < againstPosition) {
      return Operation.from(operation);
    }

    const isInsertAtSamePosition = position === againstPosition
      && segments.length === arrayKey.length + 1
      && operation.type === OperationType.Insert
      && index instanceof DataIndex;

    const isInsert = againstOp.type === OperationType.Insert;

    /**
     * Cover case 2 and the exception of case 4
     */
    if (isInsertAtSamePosition && (againstIsLater || !isInsert)) {
      return Operation.from(operation);
    }

    /**
     * Cover case 4
     */
    if (!isInsert && position === againstPosition) {
      return this.#createNeutral(operation);
    }

    /**
     * Cover cases 3 and 4
     */
    const newOp = Operation.from(operation);

    segments[arrayKey.length] = String(position + (isInsert ? 1 : -1));
    newOp.index = index.withDataKey(createDataKey(segments.join('.')));

    return newOp;
  }

  /**
   * Method that transforms data or text operation against writing or deleting the data at a key in the same block
   *
   * A write replaces everything at its key. It is either a Modify operation, or an Insert operation outside of an array.
   * An Insert without data replaces nothing: operations at its key and under it are returned unchanged, except for another such Insert
   * and a Delete at its key, which follow the cases below
   *
   * Cases:
   * 1. Operation is under the key of the againstOp
   * - Its data is replaced or deleted, so return Neutral operation whatever the order
   *
   * 2. Operation is not at the same key
   * - Return copy of the current operation. If it is above the againstOp key, it replaces or deletes what againstOp has changed
   *
   * 3. Operation is a write at the same key
   * - Against another write only the later one should survive, so return Neutral operation if againstOp is later
   * - Against a Delete return copy of the current operation, it creates the data again
   *
   * 4. Operation inserts or deletes an array element at the same key
   * - Against operation has modified the element, not its position, so return copy of the current operation
   *
   * 5. Operation is a Delete or a text operation at the same key
   * - Data it applies to is replaced or deleted, so return Neutral operation whatever the order
   * @param operation - Operation to be transformed
   * @param againstOp - Modify operation, or Insert or Delete operation outside of an array
   * @param againstIsLater - true if againstOp comes after the current operation, false if it comes before
   * @returns new transformed operation
   */
  #transformAgainstDataAtKey<T extends OperationType>(operation: Operation<T>, againstOp: Operation<OperationType>, againstIsLater: boolean): Operation<T> | Operation<OperationType.Neutral> {
    const index = operation.index as DataIndex | TextIndex;
    const key = String(index.dataKey);
    const againstKey = String((againstOp.index as DataIndex).dataKey);
    const isDeleteAtKey = index instanceof DataIndex && operation.type === OperationType.Delete && key === againstKey;

    if (this.#isEmptyInsert(againstOp) && !this.#isEmptyInsert(operation) && !isDeleteAtKey) {
      return Operation.from(operation);
    }

    /**
     * Cover case 1
     */
    if (key.startsWith(`${againstKey}.`)) {
      return this.#createNeutral(operation);
    }

    /**
     * Cover case 2
     */
    if (key !== againstKey) {
      return Operation.from(operation);
    }

    /**
     * Formatting is a Modify operation too, but it changes the text and doesn't replace it
     */
    const isTextOperation = index instanceof TextIndex;
    const isArrayOperation = operation.type !== OperationType.Modify && isArrayPosition(key);
    const isWrite = !isTextOperation && !isArrayOperation && operation.type !== OperationType.Delete;

    /**
     * Cover case 3
     */
    if (isWrite) {
      return againstIsLater && againstOp.type !== OperationType.Delete
        ? this.#createNeutral(operation)
        : Operation.from(operation);
    }

    /**
     * Cover case 4
     */
    if (!isTextOperation && isArrayOperation) {
      return Operation.from(operation);
    }

    /**
     * Cover case 5
     */
    return this.#createNeutral(operation);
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
