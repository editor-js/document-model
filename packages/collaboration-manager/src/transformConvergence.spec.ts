/* eslint-disable @typescript-eslint/no-magic-numbers */
import type { BlockIndex, BlockNodeSerialized, DocumentId, EditorDocumentSerialized, TextNodeSerialized } from '@editorjs/sdk';
import { createDataKey, createPluginDataName, Index, TextIndex } from '@editorjs/sdk';
import { EditorJSModel } from '@editorjs/model';
import { BatchedOperation } from './BatchedOperation.js';
import { type ModifyOperationData, Operation, OperationType } from './Operation.js';
import { UndoRedoManager } from './UndoRedoManager.js';

const documentId = 'document' as DocumentId;
const dataKey = createDataKey('text');
const pluginName = createPluginDataName('anchors');

/**
 * Creates a serialized paragraph
 * @param id - block id
 * @param value - text of the paragraph
 * @param fragments - formatting of the text
 */
function paragraph(id: string, value: string, fragments: TextNodeSerialized['fragments'] = []): BlockNodeSerialized {
  return {
    id,
    name: 'paragraph',
    plugins: {},
    data: {
      text: {
        $t: 't',
        value,
        fragments,
      },
    },
  } as unknown as BlockNodeSerialized;
}

/**
 * Creates a model with the passed blocks
 * @param blocks - blocks of the document
 */
function createModel(blocks: BlockNodeSerialized[]): EditorJSModel {
  const model = new EditorJSModel('user', { identifier: documentId });

  model.initializeDocument({ blocks });

  return model;
}

/**
 * Applies an operation the way CollaborationManager does
 * @param model - model to change
 * @param operation - operation to apply
 */
function apply(model: EditorJSModel, operation: Operation): void {
  if (operation instanceof BatchedOperation) {
    operation.operations.forEach(op => apply(model, op));

    return;
  }

  switch (operation.type) {
    case OperationType.Insert:
      model.insertData(operation.userId, operation.index, operation.data.payload as string | BlockNodeSerialized[]);
      break;
    case OperationType.Delete:
      model.removeData(operation.userId, operation.index, operation.data.payload as string | BlockNodeSerialized[]);
      break;
    case OperationType.Modify:
      model.modifyData(operation.userId, operation.index, {
        value: operation.data.payload,
        previous: (operation.data as ModifyOperationData).prevPayload,
      });
      break;
  }
}

/**
 * Applies operations one after another to a new model
 * @param blocks - initial blocks
 * @param operations - operations to apply
 */
function applyAll(blocks: BlockNodeSerialized[], operations: Operation[]): EditorDocumentSerialized {
  const model = createModel(blocks);

  operations.forEach(operation => apply(model, operation));

  return model.serialized;
}

/**
 * Returns a comparable form of the document
 * @param document - serialized document
 * @param withFormats - whether to include formatting
 */
function snapshot(document: EditorDocumentSerialized, withFormats: boolean): string {
  return JSON.stringify(document.blocks.map(({ id, data, plugins }) => {
    const { value, fragments } = data.text as TextNodeSerialized;

    /**
     * Order of the keys depends on the order they were written in and has no meaning
     */
    const pluginData = Object.entries(plugins?.[pluginName] ?? {}).sort(([a], [b]) => a.localeCompare(b));

    return [id, value, pluginData, withFormats ? fragments : null];
  }));
}

/**
 * Generates every operation of each kind on the passed blocks
 * @param blocks - current blocks of the document
 * @param author - operations author, makes everything they write distinguishable
 * @param payloads - texts to insert
 * @param withVariants - whether to include kinds which follow the same rules as others: removing links, another inline tool and another key
 */
function everyOperation(blocks: BlockNodeSerialized[], author: string, payloads: string[], withVariants = true): Operation[] {
  const operations: Operation[] = [];
  const add = (type: OperationType, index: Index, data: Operation['data']): void => {
    operations.push(new Operation(type, index, data, author));
  };

  blocks.forEach((block, blockIndex) => {
    const { value } = block.data.text as TextNodeSerialized;
    const textIndex = (start: number, end: number): Index => Index.text([{
      blockIndex,
      dataKey,
      textRange: [start, end],
      documentId,
    }]);

    for (let start = 0; start <= value.length; start++) {
      payloads.forEach(payload => add(OperationType.Insert, textIndex(start, start), { payload }));

      for (let end = start + 1; end <= value.length; end++) {
        add(OperationType.Delete, textIndex(start, end), { payload: value.slice(start, end) });
        add(OperationType.Modify, textIndex(start, end), {
          payload: {
            tool: 'link',
            data: { href: author },
          },
          prevPayload: null,
        });

        if (withVariants) {
          add(OperationType.Modify, textIndex(start, end), {
            payload: null,
            prevPayload: { tool: 'link' },
          });
        }
      }
    }

    if (withVariants && value.length > 1) {
      add(OperationType.Modify, textIndex(0, value.length - 1), {
        payload: { tool: 'bold' },
        prevPayload: null,
      });
    }

    (withVariants ? ['color', author] : ['color']).forEach(key => add(OperationType.Modify, Index.pluginData(blockIndex, pluginName, key, documentId), {
      payload: author,
      prevPayload: undefined,
    }));

    add(OperationType.Delete, Index.block(blockIndex, documentId), { payload: [block] });
  });

  for (let blockIndex = 0; blockIndex <= blocks.length; blockIndex++) {
    add(OperationType.Insert, Index.block(blockIndex, documentId), { payload: [paragraph(`by-${author}-${blocks.length}`, author)] });
  }

  return operations;
}

/**
 * Checks if the pair falls under the known limitation: text takes the formats of its neighbour when it is inserted, so they can
 * differ when it is inserted at the edge of a range that is formatted or deleted concurrently
 * @param operation - one operation of the pair
 * @param other - another one
 */
function isFormattingUndefined(operation: Operation, other: Operation): boolean {
  if (operation.type !== OperationType.Insert) {
    return other.type === OperationType.Insert && isFormattingUndefined(other, operation);
  }

  if (!(operation.index instanceof TextIndex) || !(other.index instanceof TextIndex) || other.type === OperationType.Insert) {
    return false;
  }

  return operation.index.blockIndex === other.index.blockIndex && other.index.textRange!.includes(operation.index.textRange![0]);
}

/**
 * Checks if the operation inserts text
 * @param operation - operation to check
 */
function insertsText(operation: Operation): boolean {
  return operation.type === OperationType.Insert && operation.index instanceof TextIndex;
}

/**
 * Describes operations to find a failed case
 * @param operations - operations to describe
 */
function describeOperations(...operations: Operation[]): string {
  return operations.map(({ type, index, data }) => `${type} ${index.serialize()} ${JSON.stringify(data.payload)}`).join(' | ');
}

describe('Convergence of every pair of operations', () => {
  const blocks = [
    paragraph('first', 'abcd', [{
      tool: 'link',
      range: [1, 3],
      data: { href: 'initial' },
    }] as unknown as TextNodeSerialized['fragments']),
    paragraph('second', 'xy'),
  ];

  it('should give the same document in both orders', () => {
    const failures: string[] = [];
    let checked = 0;

    for (const a of everyOperation(blocks, 'a', ['A', 'AAA'])) {
      for (const b of everyOperation(blocks, 'b', ['B', 'BBB'])) {
        const withFormats = !isFormattingUndefined(a, b);
        const aFirst = snapshot(applyAll(blocks, [a, b.transform(a)]), withFormats);
        const bFirst = snapshot(applyAll(blocks, [b, a.transform(b, true)]), withFormats);

        checked++;

        if (aFirst !== bFirst) {
          failures.push(`${describeOperations(a, b)}: ${aFirst} !== ${bFirst}`);
        }
      }
    }

    expect(failures).toEqual([]);
    expect(checked).toBeGreaterThan(4000);
  });

  it('should undo an operation the same way before and after any remote one', () => {
    const failures: string[] = [];

    for (const local of everyOperation(blocks, 'a', ['A', 'AAA'])) {
      const current = applyAll(blocks, [local]).blocks;
      const undo = local.inverse();

      for (const remote of everyOperation(current, 'b', ['B', 'BBB'])) {
        const manager = new UndoRedoManager();

        manager.put(local);
        manager.transformStacks(remote);

        const rebased = manager.undo();
        const withFormats = !isFormattingUndefined(undo, remote);
        const actual = snapshot(applyAll(current, rebased === undefined ? [remote] : [remote, rebased]), withFormats);
        const expected = snapshot(applyAll(current, [undo, remote.transform(undo)]), withFormats);

        if (actual !== expected) {
          failures.push(`${describeOperations(local, remote)}: ${actual} !== ${expected}`);
        }
      }
    }

    expect(failures).toEqual([]);
  });

  it('should undo and redo two steps the same way before and after any remote operation', () => {
    const initial = [paragraph('first', 'ab')];
    const failures: string[] = [];

    /**
     * Takes every operation the stack returns
     * @param take - undo or redo
     */
    const drain = (take: () => Operation | undefined): Operation[] => {
      const operations: Operation[] = [];

      for (let operation = take(); operation !== undefined; operation = take()) {
        operations.push(operation);
      }

      return operations;
    };

    /**
     * Compares applying `remote` and then the rebased steps with applying the original steps and then `remote` carried past them
     * @param document - blocks both sides start from
     * @param remote - remote operation
     * @param rebased - steps the stack returned after rebasing
     * @param original - steps the stack would return without the remote operation
     */
    const compare = (document: BlockNodeSerialized[], remote: Operation, rebased: Operation[], original: Operation[]): void => {
      const withFormats = ![remote, ...original].some(insertsText);
      const carried = original.reduce((result, step) => result.transform(step), remote);
      const actual = snapshot(applyAll(document, [remote, ...rebased]), withFormats);
      const expected = snapshot(applyAll(document, [...original, carried]), withFormats);

      if (actual !== expected) {
        failures.push(`${describeOperations(remote, ...original)}: ${actual} !== ${expected}`);
      }
    };

    for (const first of everyOperation(initial, 'a', ['AA'], false)) {
      const afterFirst = applyAll(initial, [first]).blocks;

      for (const second of everyOperation(afterFirst, 'c', ['C'], false)) {
        const afterSecond = applyAll(afterFirst, [second]).blocks;

        for (const remote of everyOperation(afterSecond, 'b', ['B'], false)) {
          const manager = new UndoRedoManager();

          manager.put(first);
          manager.put(second);
          manager.transformStacks(remote);

          compare(afterSecond, remote, drain(() => manager.undo()), [second.inverse(), first.inverse()]);
        }

        for (const remote of everyOperation(initial, 'b', ['B'], false)) {
          const manager = new UndoRedoManager();

          manager.put(first);
          manager.put(second);
          drain(() => manager.undo());
          manager.transformStacks(remote);

          compare(initial, remote, drain(() => manager.redo()), [first, second]);
        }
      }
    }

    expect(failures.slice(0, 10)).toEqual([]);
  });

  describe('Two users insert the same block', () => {
    /**
     * Generates operations which insert the block with the id `restored`, at every index and with every content
     * @param author - operations author
     */
    const everyRestore = (author: string): Operation[] => blocks.concat(blocks[0]).flatMap((_, blockIndex) => ['same', author]
      .map(value => new Operation(OperationType.Insert, Index.block(blockIndex, documentId), { payload: [paragraph('restored', value)] }, author)));

    it('should give the same document in both orders', () => {
      const failures: string[] = [];

      for (const a of everyRestore('a')) {
        for (const b of [...everyRestore('b'), ...everyOperation(blocks, 'b', ['B'])]) {
          for (const [first, second] of [[a, b], [b, a]]) {
            const actual = snapshot(applyAll(blocks, [second, first.transform(second, true)]), true);
            const expected = snapshot(applyAll(blocks, [first, second.transform(first)]), true);

            if (actual !== expected) {
              failures.push(`${describeOperations(first, second)}: ${actual} !== ${expected}`);
            }
          }
        }
      }

      expect(failures).toEqual([]);
    });

    it('should not undo a deletion after a collaborator has restored the block', () => {
      const initial = [blocks[0], paragraph('restored', 'same'), blocks[1]];
      const failures: string[] = [];

      for (const older of everyOperation(initial, 'a', ['A'], false)) {
        const changed = applyAll(initial, [older]).blocks;
        const blockIndex = changed.findIndex(({ id }) => id === 'restored');

        if (blockIndex === -1) {
          continue;
        }

        const deletion = new Operation(OperationType.Delete, Index.block(blockIndex, documentId), { payload: [changed[blockIndex]] }, 'a');
        const current = applyAll(changed, [deletion]).blocks;
        const undoOlder = older.inverse();
        const withFormats = !insertsText(undoOlder);

        for (const remote of everyRestore('b').filter(({ index }) => (index as BlockIndex).blockIndex <= current.length)) {
          const manager = new UndoRedoManager();

          manager.put(older);
          manager.put(deletion);
          manager.transformStacks(remote);

          const undone = manager.undo();
          const actual = snapshot(applyAll(current, undone === undefined ? [remote] : [remote, undone]), withFormats);

          /**
           * The same as if the user had not deleted the block, and the collaborator had replaced it
           */
          const replacement = remote.transform(deletion.inverse(), true);
          const expected = snapshot(applyAll(changed, [undoOlder, replacement.transform(undoOlder)]), withFormats);

          if (actual !== expected || manager.undo() !== undefined) {
            failures.push(`${describeOperations(older, remote)}: ${actual} !== ${expected}`);
          }
        }
      }

      expect(failures).toEqual([]);
    });
  });
});
