import type { BlockIndex, DocumentId, PluginDataIndex, TextIndex } from '@editorjs/sdk';
import { createDataKey, createPluginDataName, Index } from '@editorjs/sdk';
import { BatchedOperation } from './BatchedOperation.js';
import { Operation, OperationType } from './Operation.js';
import { OperationsTransformer } from './OperationsTransformer.js';

/* eslint-disable @typescript-eslint/no-magic-numbers */
describe('OperationsTransformer', () => {
  let transformer: OperationsTransformer;

  beforeEach(() => {
    transformer = new OperationsTransformer();
  });

  describe('transform', () => {
    const dataIndex = (blockIndex: number, dataKey: ReturnType<typeof createDataKey>): Index =>
      Index.data(blockIndex, dataKey, 'doc1' as DocumentId);

    it('should not transform operations on different documents', () => {
      const operation = new Operation(
        OperationType.Insert,
        Index.block(0, 'doc1' as DocumentId),
        { payload: 'test' },
        'user1',
        1
      );

      const againstOp = new Operation(
        OperationType.Insert,
        Index.block(0, 'doc2' as DocumentId),
        { payload: 'test' },
        'user2',
        1
      );

      const result = transformer.transform(operation, againstOp);

      expect(result).toEqual(operation);
    });

    describe('Block operations transformation', () => {
      describe('Against block operations', () => {
        it('should increase block index when transforming against Insert operation', () => {
          const operation = new Operation(
            OperationType.Insert,
            Index.block(2, 'doc1' as DocumentId),
            { payload: 'test' },
            'user1',
            1
          );

          const againstOp = new Operation(
            OperationType.Insert,
            Index.block(1, 'doc1' as DocumentId),
            { payload: 'test' },
            'user2',
            1
          );

          const result = transformer.transform(operation, againstOp);

          expect((result.index as BlockIndex).blockIndex).toBe(3);
        });

        it('should decrease block index when transforming against Delete operation before current block', () => {
          const operation = new Operation(
            OperationType.Insert,
            Index.block(2, 'doc1' as DocumentId),
            { payload: 'test' },
            'user1',
            1
          );

          const againstOp = new Operation(
            OperationType.Delete,
            Index.block(1, 'doc1' as DocumentId),
            { payload: 'test' },
            'user2',
            1
          );

          const result = transformer.transform(operation, againstOp);

          expect((result.index as BlockIndex).blockIndex).toBe(1);
        });

        it('should return Neutral operation when transforming against Delete operation of the same block', () => {
          const operation = new Operation(
            OperationType.Modify,
            Index.block(1, 'doc1' as DocumentId),
            { payload: 'test' },
            'user1',
            1
          );

          const againstOp = new Operation(
            OperationType.Delete,
            Index.block(1, 'doc1' as DocumentId),
            { payload: 'test' },
            'user2',
            1
          );

          const result = transformer.transform(operation, againstOp);

          expect(result.type).toBe(OperationType.Neutral);
        });

        it('should not change block operation when against block operation is Modify', () => {
          const operation = new Operation(
            OperationType.Insert,
            Index.block(2, 'doc1' as DocumentId),
            { payload: 'test' },
            'user1',
            1
          );

          const againstOp = new Operation(
            OperationType.Modify,
            Index.block(1, 'doc1' as DocumentId),
            {
              payload: 'x',
              prevPayload: null,
            },
            'user2',
            1
          );

          const result = transformer.transform(operation, againstOp);

          expect((result.index as BlockIndex).blockIndex).toBe(2);
        });
      });

      describe('Against text operations', () => {
        it('should not transform block operation against text operation', () => {
          const operation = new Operation(
            OperationType.Insert,
            Index.block(1, 'doc1' as DocumentId),
            { payload: 'test' },
            'user1',
            1
          );

          const againstOp = new Operation(
            OperationType.Insert,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [0, 1],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'a' },
            'user2',
            1
          );

          const result = transformer.transform(operation, againstOp);

          expect(result).toEqual(operation);
        });
      });

      describe('Against data operations', () => {
        it('should not change block operation when against operation is data operation', () => {
          const operation = new Operation(
            OperationType.Insert,
            Index.block(1, 'doc1' as DocumentId),
            { payload: 'test' },
            'user1',
            1
          );

          const againstOp = new Operation(
            OperationType.Modify,
            dataIndex(1, createDataKey('valueA')),
            {
              payload: { x: true },
              prevPayload: null,
            },
            'user2',
            undefined
          );

          const result = transformer.transform(operation, againstOp);

          expect(result).toEqual(operation);
        });
      });
    });

    describe('Text operations transformation', () => {
      describe('against data operations', () => {
        it('should not change text operation when against data op is on the same block', () => {
          const textKey = createDataKey('text');
          const operation = new Operation(
            OperationType.Insert,
            Index.text([{
              blockIndex: 1,
              dataKey: textKey,
              textRange: [2, 5],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'abc' },
            'user1',
            4
          );

          const againstOp = new Operation(
            OperationType.Modify,
            dataIndex(1, createDataKey('valueA')),
            {
              payload: { x: true },
              prevPayload: null,
            },
            'user2',
            undefined
          );

          const result = transformer.transform(operation, againstOp);

          expect(result).toEqual(operation);
        });
      });

      describe('Against text Insert operations', () => {
        it('should shift right text range when Insert is before current operation', () => {
          const operation = new Operation(
            OperationType.Insert,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [5, 8],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'test' },
            'user1',
            1
          );

          const againstOp = new Operation(
            OperationType.Insert,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [2, 2],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'abc' },
            'user2',
            1
          );

          const result = transformer.transform(operation, againstOp);

          expect((result.index as TextIndex).textRange).toEqual([8, 11]);
        });

        it('should extend text range when Insert is inside current operation range', () => {
          const operation = new Operation(
            OperationType.Modify,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [2, 8],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'test' },
            'user1',
            1
          );

          const againstOp = new Operation(
            OperationType.Insert,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [4, 4],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'abc' },
            'user2',
            1
          );

          const result = transformer.transform(operation, againstOp);

          expect((result.index as TextIndex).textRange).toEqual([2, 11]);
        });
      });

      describe('Against text Delete operations', () => {
        it('should shift text range left when Delete is before current operation', () => {
          const operation = new Operation(
            OperationType.Insert,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [8, 10],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'test' },
            'user1',
            1
          );

          const againstOp = new Operation(
            OperationType.Delete,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [2, 5],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'abc' },
            'user2',
            1
          );

          const result = transformer.transform(operation, againstOp);

          expect((result.index as TextIndex).textRange).toEqual([5, 7]);
        });

        it('should return Neutral operation when Delete fully covers current operation', () => {
          const operation = new Operation(
            OperationType.Modify,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [3, 5],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'test' },
            'user1',
            1
          );

          const againstOp = new Operation(
            OperationType.Delete,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [2, 8],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'abcdef' },
            'user2',
            1
          );

          const result = transformer.transform(operation, againstOp);

          expect(result.type).toBe(OperationType.Neutral);
        });

        it('should return Neutral when an Insert starts strictly inside the deleted range', () => {
          const operation = new Operation(
            OperationType.Insert,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [8, 10],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'ab' },
            'user1',
            1
          );

          const againstOp = new Operation(
            OperationType.Delete,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [5, 9],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'xxxx' },
            'user2',
            1
          );

          const result = transformer.transform(operation, againstOp);

          expect(result.type).toBe(OperationType.Neutral);
        });

        it('should not trim an Insert that starts before the deleted range', () => {
          const operation = new Operation(
            OperationType.Insert,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [5, 8],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'abc' },
            'user1',
            1
          );

          const againstOp = new Operation(
            OperationType.Delete,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [7, 11],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'abcd' },
            'user2',
            1
          );

          const result = transformer.transform(operation, againstOp);

          expect((result.index as TextIndex).textRange).toEqual([5, 8]);
          expect(result.data.payload).toEqual('abc');
        });

        it('should shrink range when delete is strictly inside the current text range', () => {
          const operation = new Operation(
            OperationType.Modify,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [4, 14],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: { tool: 'bold' } },
            'user1',
            1
          );

          const againstOp = new Operation(
            OperationType.Delete,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [6, 9],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'abc' },
            'user2',
            1
          );

          const result = transformer.transform(operation, againstOp);

          expect((result.index as TextIndex).textRange).toEqual([4, 11]);
        });
      });

      describe('Against text Modify operations', () => {
        it('should leave text operation unchanged when against operation is Modify', () => {
          const operation = new Operation(
            OperationType.Insert,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [2, 5],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'abc' },
            'user1',
            1
          );

          const againstOp = new Operation(
            OperationType.Modify,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [3, 4],
              documentId: 'doc1' as DocumentId,
            }]),
            {
              payload: { tool: 'bold' },
              prevPayload: null,
            },
            'user2',
            1
          );

          const result = transformer.transform(operation, againstOp);

          expect(result.type).toBe(operation.type);
          expect((result.index as TextIndex).textRange).toEqual((operation.index as TextIndex).textRange);
          expect(result.data).toEqual(operation.data);
        });
      });
    });

    describe('Data operations transformation', () => {
      const dataKeyA = createDataKey('valueA');
      const dataKeyB = createDataKey('valueB');

      describe('Against data (value) operations', () => {
        it('should leave operation unchanged when against data op targets a different block', () => {
          const operation = new Operation(
            OperationType.Modify,
            dataIndex(2, dataKeyA),
            {
              payload: { n: 1 },
              prevPayload: null,
            },
            'user1',
            3
          );

          const againstOp = new Operation(
            OperationType.Modify,
            dataIndex(1, dataKeyA),
            {
              payload: { n: 2 },
              prevPayload: null,
            },
            'user2',
            undefined
          );

          const result = transformer.transform(operation, againstOp);

          expect(result).toEqual(operation);
        });

        it('should leave operation unchanged when against data op targets a different data key', () => {
          const operation = new Operation(
            OperationType.Modify,
            dataIndex(1, dataKeyA),
            {
              payload: { n: 1 },
              prevPayload: null,
            },
            'user1',
            3
          );

          const againstOp = new Operation(
            OperationType.Modify,
            dataIndex(1, dataKeyB),
            {
              payload: { n: 2 },
              prevPayload: null,
            },
            'user2',
            undefined
          );

          const result = transformer.transform(operation, againstOp);

          expect(result).toEqual(operation);
        });

        it('should return Neutral when same block and data key and against op is later', () => {
          const index = dataIndex(1, dataKeyA);
          const operation = new Operation(
            OperationType.Modify,
            index,
            {
              payload: { n: 1 },
              prevPayload: null,
            },
            'user1',
            3
          );

          const againstOp = new Operation(
            OperationType.Modify,
            index,
            {
              payload: { n: 2 },
              prevPayload: null,
            },
            'user2',
            3
          );

          const result = transformer.transform(operation, againstOp, true);

          expect(result.type).toBe(OperationType.Neutral);
        });

        it('should leave operation unchanged when same block and data key and against op is earlier, even without a revision', () => {
          const index = dataIndex(1, dataKeyA);
          const operation = new Operation(
            OperationType.Modify,
            index,
            {
              payload: { n: 1 },
              prevPayload: null,
            },
            'user1',
            3
          );

          const againstOp = new Operation(
            OperationType.Modify,
            index,
            {
              payload: { n: 2 },
              prevPayload: null,
            },
            'user2',
            undefined
          );

          const result = transformer.transform(operation, againstOp);

          expect(result).toEqual(operation);
        });
      });
    });
  });

  describe('Plugin data operations transformation', () => {
    const pluginIndex = (blockIndex: number, key = 'id'): Index =>
      Index.pluginData(blockIndex, createPluginDataName('anchors'), key, 'doc1' as DocumentId);

    const pluginOp = (blockIndex: number, key = 'id'): Operation<OperationType.Modify> => new Operation(
      OperationType.Modify,
      pluginIndex(blockIndex, key),
      {
        payload: false,
        prevPayload: true,
      },
      'user1',
      1
    );

    it('should shift the block index when a block is inserted above', () => {
      const operation = pluginOp(2);
      const againstOp = new Operation(
        OperationType.Insert,
        Index.block(0, 'doc1' as DocumentId),
        { payload: [] },
        'user2',
        1
      );

      const result = transformer.transform(operation, againstOp);

      expect((result.index as PluginDataIndex).blockIndex).toBe(3);
      expect((result.index as PluginDataIndex).pluginName).toBe('anchors');
    });

    it('should become Neutral when its own block is removed', () => {
      const operation = pluginOp(2);
      const againstOp = new Operation(
        OperationType.Delete,
        Index.block(2, 'doc1' as DocumentId),
        { payload: [] },
        'user2',
        1
      );

      expect(transformer.transform(operation, againstOp).type).toBe(OperationType.Neutral);
    });

    /**
     * The divergence this guards against: the client holding the unsent write applies the
     * remote value, and its own operation is never echoed back to it, so nothing restores the
     * value the server ends up holding. The same rule covers data values already
     */
    it('should become Neutral against a later write to the same key', () => {
      const incoming = pluginOp(2);
      const unsentLocal = new Operation(
        OperationType.Modify,
        pluginIndex(2),
        {
          payload: true,
          prevPayload: false,
        },
        'user2'
      );

      expect(transformer.transform(incoming, unsentLocal, true).type).toBe(OperationType.Neutral);
    });

    it('should be applied over a write the server took before it, even without a revision', () => {
      const operation = pluginOp(2);
      const againstOp = pluginOp(2);

      againstOp.rev = undefined;

      const result = transformer.transform(operation, againstOp);

      expect(result.serialize()).toEqual(operation.serialize());
    });

    it('should not be transformed against an unsent write to another key of the same plugin', () => {
      const incoming = pluginOp(2, 'visible');
      const unsentLocal = new Operation(
        OperationType.Modify,
        pluginIndex(2, 'id'),
        {
          payload: true,
          prevPayload: false,
        },
        'user2'
      );

      const result = transformer.transform(incoming, unsentLocal, true);

      /**
       * Compared serialized, so this covers the index, the payloads, the user and the
       * revision. Asserting the type alone says only that the operation was not neutralised,
       * which is not what "not transformed" means
       */
      expect(result.serialize()).toEqual(incoming.serialize());
    });

    it('should not be transformed against an unsent write to another plugin', () => {
      const incoming = pluginOp(2);
      const unsentLocal = new Operation(
        OperationType.Modify,
        Index.pluginData(2, createPluginDataName('spoiler'), 'id', 'doc1' as DocumentId),
        {
          payload: true,
          prevPayload: false,
        },
        'user2'
      );

      const result = transformer.transform(incoming, unsentLocal, true);

      /**
       * Compared serialized, so this covers the index, the payloads, the user and the
       * revision. Asserting the type alone says only that the operation was not neutralised,
       * which is not what "not transformed" means
       */
      expect(result.serialize()).toEqual(incoming.serialize());
    });

    it('should not be transformed against an unsent write to the same key of another block', () => {
      const incoming = pluginOp(2);
      const unsentLocal = new Operation(
        OperationType.Modify,
        pluginIndex(3),
        {
          payload: true,
          prevPayload: false,
        },
        'user2'
      );

      const result = transformer.transform(incoming, unsentLocal, true);

      /**
       * Compared serialized, so this covers the index, the payloads, the user and the
       * revision. Asserting the type alone says only that the operation was not neutralised,
       * which is not what "not transformed" means
       */
      expect(result.serialize()).toEqual(incoming.serialize());
    });

    it('should transform a text operation against a plugin data operation without throwing', () => {
      const operation = new Operation(
        OperationType.Insert,
        Index.text([{
          blockIndex: 1,
          dataKey: createDataKey('text'),
          textRange: [0, 0],
          documentId: 'doc1' as DocumentId,
        }]),
        { payload: 'abc' },
        'user1',
        1
      );

      const result = transformer.transform(operation, pluginOp(1));

      expect(result.type).toBe(OperationType.Insert);
    });

    it('should transform a block operation against a plugin data operation without throwing', () => {
      const operation = new Operation(
        OperationType.Insert,
        Index.block(0, 'doc1' as DocumentId),
        { payload: [] },
        'user1',
        1
      );

      const result = transformer.transform(operation, pluginOp(0));

      expect(result.type).toBe(OperationType.Insert);
    });

    it('should invert a plugin data operation by swapping the payloads', () => {
      const inverted = pluginOp(2).inverse();

      expect(inverted.data).toEqual({
        payload: true,
        prevPayload: false,
      });
    });
  });

  /**
   * Shorthand for a text operation in one input of the document
   * @param type - operation type
   * @param range - text range
   * @param data - operation data
   */
  const textOp = (type: OperationType, range: [number, number], data: Operation['data']): Operation => new Operation(
    type,
    Index.text([{
      blockIndex: 0,
      dataKey: createDataKey('text'),
      textRange: range,
      documentId: 'doc1' as DocumentId,
    }]),
    data,
    'user1',
    1
  );
  const insert = (position: number, payload: string): Operation => textOp(OperationType.Insert, [position, position], { payload });
  const remove = (start: number, payload: string): Operation => textOp(OperationType.Delete, [start, start + payload.length], { payload });
  const link = (range: [number, number], href: string, tool = 'link'): Operation => textOp(OperationType.Modify, range, {
    payload: {
      tool,
      data: { href },
    },
    prevPayload: null,
  });
  const unlink = (range: [number, number]): Operation => textOp(OperationType.Modify, range, {
    payload: null,
    prevPayload: { tool: 'link' },
  });
  const blockOp = (type: OperationType, blockIndex: number): Operation => new Operation(
    type,
    Index.block(blockIndex, 'doc1' as DocumentId),
    { payload: [] },
    'user1',
    1
  );
  const valueOp = (index: Index): Operation => new Operation(
    OperationType.Modify,
    index,
    {
      payload: 1,
      prevPayload: 0,
    },
    'user1',
    1
  );
  const dataValue = (): Operation => valueOp(Index.data(0, createDataKey('value'), 'doc1' as DocumentId));
  const pluginValue = (): Operation => valueOp(Index.pluginData(0, createPluginDataName('anchors'), 'id', 'doc1' as DocumentId));
  const rangeOf = (operation: Operation): unknown => (operation.index as TextIndex).textRange;

  describe('Transform order', () => {
    it('should shift a text Insert on a position tie when against op is earlier', () => {
      expect(rangeOf(transformer.transform(insert(2, 'ab'), insert(2, 'xyz')))).toEqual([5, 5]);
    });

    it('should keep a text Insert on a position tie when against op is later', () => {
      expect(rangeOf(transformer.transform(insert(2, 'ab'), insert(2, 'xyz'), true))).toEqual([2, 2]);
    });

    it('should shift a block Insert on an index tie when against op is earlier', () => {
      const result = transformer.transform(blockOp(OperationType.Insert, 1), blockOp(OperationType.Insert, 1));

      expect((result.index as BlockIndex).blockIndex).toBe(2);
    });

    it('should keep a block Insert on an index tie when against op is later', () => {
      const result = transformer.transform(blockOp(OperationType.Insert, 1), blockOp(OperationType.Insert, 1), true);

      expect((result.index as BlockIndex).blockIndex).toBe(1);
    });
  });

  describe.each([false, true])('Positions, with againstIsLater: %s', (againstIsLater) => {
    it('should leave a text Insert unchanged against an Insert inside the span its text will take', () => {
      const operation = insert(2, 'abc');

      expect(transformer.transform(operation, insert(3, 'Z'), againstIsLater).serialize()).toEqual(operation.serialize());
    });

    it('should shift a text Insert against an Insert before it', () => {
      const result = transformer.transform(insert(3, 'abc'), insert(1, 'Z'), againstIsLater);

      expect(rangeOf(result)).toEqual([4, 4]);
      expect(result.data.payload).toBe('abc');
    });

    it('should add text inserted inside of its range to a Delete', () => {
      const result = transformer.transform(remove(1, 'ell'), insert(2, 'Q'), againstIsLater);

      expect(rangeOf(result)).toEqual([1, 5]);
      expect(result.data.payload).toBe('eQll');
      expect(result.inverse().type).toBe(OperationType.Insert);
      expect(result.inverse().data.payload).toBe('eQll');
    });

    it.each([
      ['before the range', 0, 'QQ', 0],
      ['at the start of the range', 1, 'QQQQ', 1],
      ['at the end of the range', 4, 'QQ', 1],
      ['after the range', 5, 'QQ', 2],
    ])('should place an Insert against a Delete by its start position: %s', (_, position, payload, expected) => {
      const result = transformer.transform(insert(position, payload), remove(1, 'ell'), againstIsLater);

      expect(rangeOf(result)).toEqual([expected, expected]);
      expect(result.data.payload).toBe(payload);
    });

    it.each(['Q', 'QQQQ'])('should return Neutral for an Insert of %s strictly inside of a deleted range', (payload) => {
      expect(transformer.transform(insert(2, payload), remove(1, 'ell'), againstIsLater).type).toBe(OperationType.Neutral);
    });

    it('should return Neutral for two Deletes of the same range', () => {
      expect(transformer.transform(remove(1, 'ell'), remove(1, 'ell'), againstIsLater).type).toBe(OperationType.Neutral);
    });

    it('should leave a block Insert unchanged against a Delete at the same index', () => {
      const operation = blockOp(OperationType.Insert, 1);

      expect(transformer.transform(operation, blockOp(OperationType.Delete, 1), againstIsLater).serialize()).toEqual(operation.serialize());
    });

    it('should shift a block Delete against an Insert at the same index', () => {
      const result = transformer.transform(blockOp(OperationType.Delete, 1), blockOp(OperationType.Insert, 1), againstIsLater);

      expect(result.type).toBe(OperationType.Delete);
      expect((result.index as BlockIndex).blockIndex).toBe(2);
    });

    it.each([
      ['text', insert(1, 'a'), insert(0, 'b')],
      ['block', blockOp(OperationType.Insert, 0), blockOp(OperationType.Delete, 0)],
      ['data value', dataValue(), dataValue()],
      ['plugin data', pluginValue(), pluginValue()],
    ])('should leave a %s operation unchanged against a Neutral one at the same index', (_, operation, original) => {
      const neutral = new Operation(OperationType.Neutral, original.index, { payload: [] }, 'user2', 1);

      expect(transformer.transform(operation, neutral, againstIsLater).serialize()).toEqual(operation.serialize());
    });

    it.each([
      ['Insert against Delete', insert(1, 'abc'), remove(2, 'll')],
      ['Delete against Insert', remove(1, 'ell'), insert(2, 'Q')],
      ['Delete against Delete', remove(1, 'ell'), remove(2, 'lo')],
      ['Modify against Modify', link([0, 8], 'a.com'), link([2, 5], 'b.com')],
    ])('should not change its inputs: %s', (_, operation, against) => {
      const before = [JSON.stringify(operation.serialize()), JSON.stringify(against.serialize())];

      transformer.transform(operation, against, againstIsLater);

      expect([JSON.stringify(operation.serialize()), JSON.stringify(against.serialize())]).toEqual(before);
    });

    it.each([
      ['another tool', link([0, 5], 'a.com'), link([0, 5], '', 'bold')],
      ['a range that only touches it', link([0, 5], 'a.com'), link([5, 8], 'b.com')],
    ])('should leave formatting unchanged against %s', (_, operation, against) => {
      expect(transformer.transform(operation, against, againstIsLater).serialize()).toEqual(operation.serialize());
    });
  });

  describe('Formatting against formatting with the same tool', () => {
    it.each([
      ['Format against Format', link([0, 5], 'a.com'), link([0, 5], 'b.com')],
      ['Format against Unformat', link([0, 5], 'a.com'), unlink([0, 5])],
      ['Unformat against Format', unlink([0, 5]), link([0, 5], 'b.com')],
    ])('should return Neutral against a later one on the same range: %s', (_, operation, against) => {
      expect(transformer.transform(operation, against, true).type).toBe(OperationType.Neutral);
      expect(transformer.transform(operation, against).serialize()).toEqual(operation.serialize());
    });

    it('should return Neutral when a later one covers it', () => {
      expect(transformer.transform(link([2, 4], 'a.com'), link([0, 5], 'b.com'), true).type).toBe(OperationType.Neutral);
    });

    it('should lose the left part a later one overlaps', () => {
      const result = transformer.transform(link([2, 8], 'a.com'), link([0, 5], 'b.com'), true);

      expect(rangeOf(result)).toEqual([5, 8]);
      expect(result.data).toEqual(link([2, 8], 'a.com').data);
    });

    it('should lose the right part a later one overlaps', () => {
      expect(rangeOf(transformer.transform(link([0, 5], 'a.com'), link([2, 8], 'b.com'), true))).toEqual([0, 2]);
    });

    it('should split into two around a later one strictly inside of it', () => {
      const operation = link([0, 8], 'a.com');
      const result = transformer.transform(operation, link([2, 5], 'b.com'), true);

      expect(result).toBeInstanceOf(BatchedOperation);
      expect((result as BatchedOperation).operations.map(rangeOf)).toEqual([[0, 2], [5, 8]]);
      expect((result as BatchedOperation).operations.map(op => op.data)).toEqual([operation.data, operation.data]);
    });

    it('should not split against an earlier one strictly inside of it', () => {
      const operation = link([0, 8], 'a.com');

      expect(transformer.transform(operation, link([2, 5], 'b.com')).serialize()).toEqual(operation.serialize());
    });
  });
});
