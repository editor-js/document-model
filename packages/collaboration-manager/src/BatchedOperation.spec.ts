import { createDataKey, Index, type TextIndex, type TextRange } from '@editorjs/sdk';
import { BatchedOperation } from './BatchedOperation.js';
import type { SerializedOperation } from './Operation.js';
import { Operation, OperationType } from './Operation.js';

const createIndexByRange = (range: TextRange): Index => Index.text([{
  blockIndex: 0,
  dataKey: createDataKey('key'),
  textRange: range,
}]);

const templateIndex = createIndexByRange([0, 0]);

const userId = 'user';

describe('BatchedOperation', () => {
  it('should add Insert operation to batch', () => {
    const op1 = new Operation(OperationType.Insert, templateIndex, { payload: 'a' }, userId);
    const op2 = new Operation(OperationType.Insert, createIndexByRange([1, 1]), { payload: 'b' }, userId);

    const batch = new BatchedOperation(op1);

    batch.add(op2);

    const operations = batch.operations;

    expect(operations).toEqual([op1, op2]);
  });

  it('should add Delete operation to batch', () => {
    const op1 = new Operation(OperationType.Delete, templateIndex, { payload: 'a' }, userId);
    const op2 = new Operation(OperationType.Delete, createIndexByRange([1, 1]), { payload: 'b' }, userId);

    const batch = new BatchedOperation(op1);

    batch.add(op2);

    const operations = batch.operations;

    expect(operations).toEqual([op1, op2]);
  });

  describe('from()', () => {
    it('should create a new batch from an existing batch', () => {
      const op1 = new Operation(OperationType.Insert, templateIndex, { payload: 'a' }, userId);
      const op2 = new Operation(OperationType.Insert, createIndexByRange([1, 1]), { payload: 'b' }, userId);

      const originalBatch = new BatchedOperation(op1);

      originalBatch.add(op2);

      const newBatch = BatchedOperation.from(originalBatch);

      expect(newBatch.operations).toStrictEqual(originalBatch.operations);
      expect(newBatch).not.toBe(originalBatch); // Should be a new instance
    });

    it('should create a new batch from serialized operation', () => {
      const serializedOp: SerializedOperation<OperationType> = new Operation(OperationType.Delete, templateIndex, { payload: 'a' }, userId).serialize();

      const batch = BatchedOperation.from(serializedOp);

      expect(batch.operations[0].type).toBe(serializedOp.type);
      expect(batch.operations[0].data).toEqual(serializedOp.data);
    });
  });

  describe('inverse()', () => {
    it('should inverse all operations in the batch', () => {
      const op1 = new Operation(OperationType.Insert, templateIndex, { payload: 'a' }, userId);
      const op2 = new Operation(OperationType.Insert, createIndexByRange([1, 1]), { payload: 'b' }, userId);

      const batch = new BatchedOperation(op1);

      batch.add(op2);

      const inversedBatch = batch.inverse();

      expect(inversedBatch.operations[0].type).toBe(OperationType.Delete);
      expect(inversedBatch.operations[1].type).toBe(OperationType.Delete);
    });
  });

  describe('transform()', () => {
    it('should transform operations against another operation', () => {
      const op1 = new Operation(OperationType.Insert, createIndexByRange([1, 1]), { payload: 'a' }, userId);
      const op2 = new Operation(OperationType.Insert, createIndexByRange([2, 2]), { payload: 'b' }, userId);

      const batch = new BatchedOperation(op1);

      batch.add(op2);

      const againstOp = new Operation(OperationType.Insert, createIndexByRange([0, 0]), { payload: 'x' }, 'other-user');

      const transformedBatch = batch.transform(againstOp);

      expect(transformedBatch).not.toBeNull();
      expect(transformedBatch.operations.length).toBe(2);
      // Check if text ranges were shifted by 1 due to insertion
      /* eslint-disable @typescript-eslint/no-magic-numbers */
      expect((transformedBatch.operations[0].index as TextIndex).textRange![0]).toBe(2);
      expect((transformedBatch.operations[1].index as TextIndex).textRange![0]).toBe(3);
      /* eslint-enable @typescript-eslint/no-magic-numbers */
    });

    it('should return batch with Neutral operations if no operations can be transformed', () => {
      const op = new Operation(OperationType.Insert, createIndexByRange([1, 1]), { payload: 'a' }, userId);

      const batch = new BatchedOperation(op);

      const deleteIndex = createIndexByRange([0, 2]);

      // An operation that would make transformation impossible
      const againstOp = new Operation(OperationType.Delete, deleteIndex, { payload: 'a' }, 'other-user');

      const transformedBatch = batch.transform(againstOp);

      const neutralOp = new Operation(OperationType.Neutral, createIndexByRange([1, 1]), { payload: [] }, userId);

      expect(transformedBatch.operations[0]).toEqual(neutralOp);
    });
  });

  describe('transform() operation by operation', () => {
    /* eslint-disable @typescript-eslint/no-magic-numbers */
    const batchOf = (...operations: Operation[]): BatchedOperation => {
      const batch = new BatchedOperation(operations[0]);

      operations.slice(1).forEach(op => batch.add(op));

      return batch;
    };
    const insert = (position: number, payload: string): Operation =>
      new Operation(OperationType.Insert, createIndexByRange([position, position]), { payload }, userId);
    const format = (range: TextRange, tool = 'link'): Operation => new Operation(OperationType.Modify, createIndexByRange(range), {
      payload: { tool },
      prevPayload: null,
    }, userId);
    const ranges = (operation: Operation): unknown => (operation as BatchedOperation).operations
      .map(op => (op.index as TextIndex).textRange);

    it('should express the other operation in the document each operation applies to', () => {
      /**
       * `abc` is typed at 0 character by character, `X` was inserted at 1 of the text before that, so it is after all of them
       */
      const batch = batchOf(insert(0, 'a'), insert(1, 'b'), insert(2, 'c'));

      expect(ranges(batch.transform(insert(1, 'X')))).toEqual([[0, 0], [1, 1], [2, 2]]);
    });

    it('should flatten an operation that is split', () => {
      const batch = batchOf(format([0, 8]), format([0, 8], 'bold'));
      const result = batch.transform(format([2, 5]), true);

      expect(ranges(result)).toEqual([[0, 2], [5, 8], [0, 8]]);
    });

    it('should be Neutral only when all of its operations are', () => {
      const remote = new Operation(OperationType.Delete, createIndexByRange([0, 4]), { payload: 'abcd' }, 'other-user');
      const partly = batchOf(insert(2, 'x'), insert(8, 'y')).transform(remote);
      const fully = batchOf(insert(2, 'x'), insert(3, 'y')).transform(remote);

      expect(partly.operations.map(op => op.type)).toEqual([OperationType.Neutral, OperationType.Insert]);
      expect(partly.isNeutral).toBe(false);
      expect(fully.isNeutral).toBe(true);
    });

    it('should transform an operation against each operation of a batch', () => {
      const result = insert(2, 'x').transform(batchOf(insert(0, 'a'), insert(1, 'b')));

      expect((result.index as TextIndex).textRange).toEqual([4, 4]);
    });
    /* eslint-enable @typescript-eslint/no-magic-numbers */
  });

  describe('canAdd()', () => {
    it('should return true for consecutive text operations of same type', () => {
      const op1 = new Operation(OperationType.Insert, templateIndex, { payload: 'a' }, userId);
      const op2 = new Operation(OperationType.Insert, createIndexByRange([1, 1]), { payload: 'b' }, userId);

      const batch = new BatchedOperation(op1);

      expect(batch.canAdd(op2)).toBe(true);
    });

    it('should return false for non-consecutive text operations', () => {
      const op1 = new Operation(OperationType.Insert, templateIndex, { payload: 'a' }, userId);
      const op2 = new Operation(OperationType.Insert, createIndexByRange([2, 2]), { payload: 'b' }, userId);

      const batch = new BatchedOperation(op1);

      expect(batch.canAdd(op2)).toBe(false);
    });

    it('should return false for different operation types', () => {
      const op1 = new Operation(OperationType.Insert, templateIndex, { payload: 'a' }, userId);
      const op2 = new Operation(OperationType.Delete, createIndexByRange([1, 1]), { payload: 'b' }, userId);

      const batch = new BatchedOperation(op1);

      expect(batch.canAdd(op2)).toBe(false);
    });

    it('should return false for modify operations', () => {
      const op1 = new Operation(OperationType.Insert, templateIndex, { payload: 'a' }, userId);
      const op2 = new Operation(OperationType.Modify, createIndexByRange([1, 1]), { payload: 'b' }, userId);

      const batch = new BatchedOperation(op1);

      expect(batch.canAdd(op2)).toBe(false);
    });

    it('should return false when payload is a multi-character string', () => {
      const op1 = new Operation(OperationType.Insert, templateIndex, { payload: 'a' }, userId);
      const op2 = new Operation(OperationType.Insert, createIndexByRange([1, 1]), { payload: 'bc' }, userId);

      const batch = new BatchedOperation(op1);

      expect(batch.canAdd(op2)).toBe(false);
    });

    it('should return true for consecutive backspace Delete operations', () => {
      // Backspace: position decrements each time – [3,3], [2,2]
      /* eslint-disable @typescript-eslint/no-magic-numbers */
      const op1 = new Operation(OperationType.Delete, createIndexByRange([3, 3]), { payload: 'b' }, userId);
      const op2 = new Operation(OperationType.Delete, createIndexByRange([2, 2]), { payload: 'a' }, userId);
      /* eslint-enable @typescript-eslint/no-magic-numbers */

      const batch = new BatchedOperation(op1);

      expect(batch.canAdd(op2)).toBe(true);
    });

    it('should return true for consecutive forward Delete operations', () => {
      // Forward delete: position stays the same after each deletion – [0,0], [0,0]
      const op1 = new Operation(OperationType.Delete, templateIndex, { payload: 'a' }, userId);
      const op2 = new Operation(OperationType.Delete, templateIndex, { payload: 'b' }, userId);

      const batch = new BatchedOperation(op1);

      expect(batch.canAdd(op2)).toBe(true);
    });

    it('should return false for non-consecutive Delete operations', () => {
      // Gap of 2 – should not be batched
      /* eslint-disable @typescript-eslint/no-magic-numbers */
      const op1 = new Operation(OperationType.Delete, createIndexByRange([3, 3]), { payload: 'c' }, userId);
      const op2 = new Operation(OperationType.Delete, createIndexByRange([1, 1]), { payload: 'a' }, userId);
      /* eslint-enable @typescript-eslint/no-magic-numbers */

      const batch = new BatchedOperation(op1);

      expect(batch.canAdd(op2)).toBe(false);
    });
  });
});
