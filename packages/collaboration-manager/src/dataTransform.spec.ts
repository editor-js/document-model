/* eslint-disable @typescript-eslint/no-magic-numbers */
import type { DocumentId } from '@editorjs/sdk';
import { createDataKey, Index } from '@editorjs/sdk';
import { Operation, OperationType } from './Operation.js';

const documentId = 'doc' as DocumentId;

/**
 * Kinds of operations a case can use: `register` inserts a node without data, `text` inserts text, `format` applies an inline tool, others act on the data node at the key
 */
type Kind = 'insert' | 'register' | 'delete' | 'modify' | 'text' | 'format';

/**
 * Creates an operation
 * @param description - kind of the operation and data key, e.g. 'insert items.1'
 * @param blockIndex - index of the block
 */
function create(description: string, blockIndex = 0): Operation {
  const [kind, key] = description.split(' ') as [Kind, string];
  const dataKey = createDataKey(key);
  const dataIndex = Index.data(blockIndex, dataKey, documentId);
  const textIndex = Index.text([{
    blockIndex,
    dataKey,
    textRange: [2, kind === 'text' ? 2 : 4],
    documentId,
  }]);

  switch (kind) {
    case 'insert':
      return new Operation(OperationType.Insert, dataIndex, { payload: ['new'] }, 'user', 1);
    case 'register':
      return new Operation(OperationType.Insert, dataIndex, { payload: [] }, 'user', 1);
    case 'delete':
      return new Operation(OperationType.Delete, dataIndex, { payload: ['old'] }, 'user', 1);
    case 'modify':
      return new Operation(OperationType.Modify, dataIndex, {
        payload: 'new',
        prevPayload: 'old',
      }, 'user', 1);
    case 'text':
      return new Operation(OperationType.Insert, textIndex, { payload: 'abc' }, 'user', 1);
    case 'format':
      return new Operation(OperationType.Modify, textIndex, {
        payload: { tool: 'bold' },
        prevPayload: null,
      }, 'user', 1);
  }
}

/**
 * Transforms one operation against another, and checks that the result differs from the original only by its key
 * @param operation - operation to transform
 * @param against - operation to transform against
 * @param againstIsLater - order of the operations
 * @returns key of the result, or 'neutral'
 */
function transform(operation: string, against: string, againstIsLater: boolean): string {
  const original = create(operation);
  const result = original.transform(create(against), againstIsLater);

  expect(result).not.toBe(original);

  if (result.isNeutral) {
    expect(result.index.serialize()).toBe(original.index.serialize());

    return 'neutral';
  }

  const key = (result.index as unknown as { dataKey: string }).dataKey;

  expect(result.serialize()).toEqual(create(`${operation.split(' ')[0]} ${key}`).serialize());

  return key;
}

describe('Transforming against data operations', () => {
  describe('a node without data', () => {
    it.each([true, false])('should lose to anything written at its key and inside of it, when the other operation is later: %s', (againstIsLater) => {
      ['insert meta', 'modify meta', 'text meta', 'format meta', 'insert meta.url', 'modify meta.url', 'text meta.url', 'insert meta.0'].forEach((other) => {
        expect(transform('register meta', other, againstIsLater)).toBe('neutral');
        expect(transform(other, 'register meta', againstIsLater)).toBe(other.split(' ')[1]);
      });
    });

    it.each([true, false])('should not be affected by other keys, when the other operation is later: %s', (againstIsLater) => {
      ['insert metadata', 'insert style', 'text style', 'delete meta', 'delete meta.url'].forEach((other) => {
        expect(transform('register meta', other, againstIsLater)).toBe('meta');
      });
    });

    it('should not be affected by another block', () => {
      expect(create('register meta').transform(create('insert meta', 1)).isNeutral).toBe(false);
    });

    it('should follow the order of the operations against another one', () => {
      expect(transform('register meta', 'register meta', true)).toBe('neutral');
      expect(transform('register meta', 'register meta', false)).toBe('meta');
    });

    it('should cancel a Delete at its key', () => {
      expect(transform('delete meta', 'register meta', false)).toBe('neutral');
    });

    it('should still be an element at a position of an array', () => {
      expect(transform('register items.0', 'modify items.0', false)).toBe('items.0');
      expect(transform('text items.0', 'register items.0', false)).toBe('items.1');
    });
  });

  describe.each([false, true])('when the other operation is later: %j', (againstIsLater) => {
    it.each([
      // Elements after the inserted one move, including the one which was at its position
      ['modify items.2', 'insert items.1', 'items.3'],
      ['modify items.1', 'insert items.1', 'items.2'],
      ['delete items.1', 'insert items.1', 'items.2'],
      ['text items.1', 'insert items.1', 'items.2'],
      ['format items.1', 'insert items.1', 'items.2'],
      ['insert items.2', 'insert items.1', 'items.3'],
      ['insert items.1.checked', 'insert items.1', 'items.2.checked'],
      ['delete items.1.checked', 'insert items.1', 'items.2.checked'],
      ['modify items.1.checked', 'insert items.1', 'items.2.checked'],
      ['text items.3.content', 'insert items.1', 'items.4.content'],
      ['format items.3.content', 'insert items.1', 'items.4.content'],
      ['modify items.9', 'insert items.9', 'items.10'],

      // Elements before it stay
      ['modify items.0', 'insert items.1', 'items.0'],
      ['text items.0.content', 'insert items.1', 'items.0.content'],
      ['insert items.0', 'insert items.1', 'items.0'],

      // Elements after the deleted one move, the deleted one takes operations with it
      ['modify items.2', 'delete items.1', 'items.1'],
      ['text items.2', 'delete items.1', 'items.1'],
      ['text items.2.content', 'delete items.1', 'items.1.content'],
      ['modify items.2.depth', 'delete items.1', 'items.1.depth'],
      ['insert items.2', 'delete items.1', 'items.1'],
      ['delete items.2', 'delete items.1', 'items.1'],
      ['insert items.1', 'delete items.1', 'items.1'],
      ['delete items.1', 'delete items.1', 'neutral'],
      ['modify items.1', 'delete items.1', 'neutral'],
      ['text items.1', 'delete items.1', 'neutral'],
      ['format items.1', 'delete items.1', 'neutral'],
      ['insert items.1.checked', 'delete items.1', 'neutral'],
      ['insert items.1.children.1', 'delete items.1', 'neutral'],
      ['modify items.1.checked', 'delete items.1', 'neutral'],
      ['text items.1.content', 'delete items.1', 'neutral'],
      ['modify items.0', 'delete items.1', 'items.0'],
      ['modify items.0.depth', 'delete items.2', 'items.0.depth'],

      // Only the position in the same array is changed
      ['modify rows.2.cells.0', 'insert rows.1', 'rows.3.cells.0'],
      ['modify rows.2.cells.3', 'insert rows.2.cells.0', 'rows.2.cells.4'],
      ['modify rows.2.cells.3', 'delete rows.2.cells.0', 'rows.2.cells.2'],
      ['modify rows.1.cells.3', 'insert rows.2.cells.0', 'rows.1.cells.3'],
      ['modify rows.2', 'insert rows.2.cells.0', 'rows.2'],
      ['modify rows.3', 'insert items.1', 'rows.3'],
      ['modify items', 'insert items.1', 'items'],
      ['delete items', 'delete items.1', 'items'],
      ['modify items.length', 'insert items.0', 'items.length'],

      // Deleted object member
      ['delete meta', 'delete meta', 'neutral'],
      ['text meta', 'delete meta', 'neutral'],
      ['format meta', 'delete meta', 'neutral'],
      ['insert meta', 'delete meta', 'meta'],
      ['modify meta', 'delete meta', 'meta'],
      ['insert meta.url', 'delete meta', 'neutral'],
      ['modify meta.url', 'delete meta', 'neutral'],
      ['text meta.caption', 'delete meta', 'neutral'],
      ['format meta.caption', 'delete meta', 'neutral'],
      ['insert meta.items.0', 'delete meta', 'neutral'],
      ['delete meta', 'delete meta.url', 'meta'],

      // A write wins over everything under its key and over anything but a write at it
      ...['insert meta', 'modify meta'].flatMap(write => [
        ['insert meta.url', write, 'neutral'],
        ['delete meta.url', write, 'neutral'],
        ['modify meta.url', write, 'neutral'],
        ['text meta.caption', write, 'neutral'],
        ['format meta.caption', write, 'neutral'],
        ['insert meta.items.0', write, 'neutral'],
        ['delete meta', write, 'neutral'],
        ['text meta', write, 'neutral'],
        ['format meta', write, 'neutral'],
        ['modify metadata', write, 'metadata'],
        ['text metadata.meta', write, 'metadata.meta'],
      ]),
      ...['insert meta', 'modify meta', 'delete meta'].flatMap(operation => [
        [operation, 'insert meta.url', 'meta'],
        [operation, 'modify meta.url', 'meta'],
        [operation, 'delete meta.url', 'meta'],
        [operation, 'text meta.caption', 'meta'],
        [operation, 'format meta.caption', 'meta'],
        [operation, 'text metadata', 'meta'],
      ]),
      ['insert meta', 'text meta', 'meta'],
      ['modify meta', 'format meta', 'meta'],

      // An array element is modified: its position stays, what it holds is replaced
      ['insert items.1', 'modify items.1', 'items.1'],
      ['delete items.1', 'modify items.1', 'items.1'],
      ['text items.1', 'modify items.1', 'neutral'],
      ['format items.1', 'modify items.1', 'neutral'],
      ['text items.1.content', 'modify items.1', 'neutral'],
      ['modify items.1', 'text items.1', 'items.1'],
      ['modify items.10', 'modify items.1', 'items.10'],
    ])('should transform "%s" against "%s" to %s', (operation, against, expected) => {
      expect(transform(operation, against, againstIsLater)).toBe(expected);
    });

    it.each(['insert items.0', 'delete items.0', 'delete meta', 'insert meta', 'modify meta'])('should not affect other blocks and other kinds of data by "%s"', (against) => {
      const againstOp = create(against);
      const operations = [
        create('modify items.1', 1),
        create('text meta', 1),
        new Operation(OperationType.Insert, Index.block(0, documentId), { payload: [] }, 'user', 1),
      ];

      operations.forEach((operation) => {
        expect(operation.transform(againstOp, againstIsLater).serialize()).toEqual(operation.serialize());
      });
    });
  });

  it.each([
    ['insert items.1', 'insert items.1', 'items.2', 'items.1'],
    ['modify items.1', 'modify items.1', 'items.1', 'neutral'],
    ['modify meta', 'modify meta', 'meta', 'neutral'],
    ['insert meta', 'insert meta', 'meta', 'neutral'],
    ['insert meta', 'modify meta', 'meta', 'neutral'],
    ['modify meta', 'insert meta', 'meta', 'neutral'],
  ])('should decide "%s" against "%s" by the order', (operation, against, whenEarlier, whenLater) => {
    expect(transform(operation, against, false)).toBe(whenEarlier);
    expect(transform(operation, against, true)).toBe(whenLater);
  });
});
