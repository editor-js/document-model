/* eslint-disable @typescript-eslint/no-magic-numbers */
import type { BlockIndex, BlockNodeDataSerialized, BlockNodeDataSerializedValue, BlockNodeSerialized, DocumentId, EditorDocumentSerialized, TextNodeSerialized } from '@editorjs/sdk';
import { createDataKey, createPluginDataName, get, Index, isArrayPosition, TextIndex } from '@editorjs/sdk';
import { EditorJSModel } from '@editorjs/model';
import { BatchedOperation } from './BatchedOperation.js';
import { type ModifyOperationData, Operation, OperationType } from './Operation.js';
import { toModelData } from './toModelData.js';
import { UndoRedoManager } from './UndoRedoManager.js';
import { takeStep } from '../test/mocks/takeStep.js';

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
      model.insertData(operation.userId, operation.index, toModelData(operation));
      break;
    case OperationType.Delete:
      model.removeData(operation.userId, operation.index, toModelData(operation));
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

        const rebased = takeStep(manager, 'undo');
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

          compare(afterSecond, remote, drain(() => takeStep(manager, 'undo')), [second.inverse(), first.inverse()]);
        }

        for (const remote of everyOperation(initial, 'b', ['B'], false)) {
          const manager = new UndoRedoManager();

          manager.put(first);
          manager.put(second);
          drain(() => takeStep(manager, 'undo'));
          manager.transformStacks(remote);

          compare(initial, remote, drain(() => takeStep(manager, 'redo')), [first, second]);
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

          const undone = takeStep(manager, 'undo');
          const actual = snapshot(applyAll(current, undone === undefined ? [remote] : [remote, undone]), withFormats);

          /**
           * The same as if the user had not deleted the block, and the collaborator had replaced it
           */
          const replacement = remote.transform(deletion.inverse(), true);
          const expected = snapshot(applyAll(changed, [undoOlder, replacement.transform(undoOlder)]), withFormats);

          if (actual !== expected || takeStep(manager, 'undo') !== undefined) {
            failures.push(`${describeOperations(older, remote)}: ${actual} !== ${expected}`);
          }
        }
      }

      expect(failures).toEqual([]);
    });
  });
});

/**
 * Creates serialized text
 * @param value - text
 */
function text(value: string): TextNodeSerialized {
  return {
    $t: 't',
    value,
    fragments: [],
  } as unknown as TextNodeSerialized;
}

/**
 * Creates a block with the passed data
 * @param data - data of the block
 * @param id - block id
 */
function blockWithData(data: Record<string, unknown>, id = 'block'): BlockNodeSerialized {
  return {
    id,
    name: 'tool',
    plugins: {},
    data: data as BlockNodeDataSerialized,
  } as unknown as BlockNodeSerialized;
}

/**
 * Returns a comparable form of blocks data. Order of object members depends on the order they were written in and has no meaning
 * @param document - serialized document
 */
function dataSnapshot(document: EditorDocumentSerialized): string {
  return JSON.stringify(document.blocks.map(({ id, data, plugins }) => [id, data, plugins]), (_key, value: unknown) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return value;
    }

    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
  });
}

/**
 * Collects keypaths of the data nodes, arrays and objects of a block
 * @param value - data to go through
 * @param prefix - keypath of the data
 */
function everyKey(value: unknown, prefix = ''): string[] {
  if (typeof value !== 'object' || value === null || '$t' in value) {
    return [];
  }

  return Object.entries(value).flatMap(([name, member]) => {
    const key = prefix === '' ? name : `${prefix}.${name}`;

    return [key, ...everyKey(member, key)];
  });
}

/**
 * Generates every operation on the data of the first block, and operations of other kinds which can meet them
 * @param blocks - current blocks of the document
 * @param author - operations author, makes everything they write distinguishable
 * @param onlyRecorded - whether to skip operations which replace a node: the model turns these into a Delete and an Insert
 */
function everyDataOperation(blocks: BlockNodeSerialized[], author: string, onlyRecorded = false): Operation[] {
  if (blocks.length === 0) {
    return [];
  }

  const operations: Operation[] = [];
  const { data } = blocks[0];
  const keys = everyKey(data);
  const add = (type: OperationType, index: Index, operationData: Operation['data']): void => {
    operations.push(new Operation(type, index, operationData, author));
  };

  /**
   * Keys which don't exist yet, and the position after the last element of each array
   */
  const newKeys = ['extra', ...keys.flatMap((key) => {
    const value = get(data, key);

    if (Array.isArray(value)) {
      return [`${key}.${value.length}`];
    }

    return typeof value === 'object' && value !== null && !('$t' in value) ? [`${key}.extra`] : [];
  })];

  [...keys, ...newKeys].forEach((key) => {
    const index = Index.data(0, createDataKey(key), documentId);
    const value = get<BlockNodeDataSerializedValue>(data, key);
    const isValue = value === undefined || typeof value !== 'object';

    if (isArrayPosition(key) || value === undefined || !onlyRecorded) {
      add(OperationType.Insert, index, {
        payload: [{
          by: author,
          text: text(author),
        }],
      });
    }

    /**
     * Registering a key without data
     */
    if (value === undefined && !isArrayPosition(key)) {
      add(OperationType.Insert, index, { payload: [] });
    }

    if (value !== undefined) {
      add(OperationType.Delete, index, { payload: [value] });
    }

    if ((isValue || !onlyRecorded) && !(isArrayPosition(key) && value === undefined)) {
      add(OperationType.Modify, index, {
        payload: `value by ${author}`,
        prevPayload: isValue ? value : undefined,
      });
    }

    if (typeof value === 'object' && value !== null && '$t' in value) {
      const { value: content } = value as TextNodeSerialized;
      const textIndex = (start: number, end: number): Index => Index.text([{
        blockIndex: 0,
        dataKey: createDataKey(key),
        textRange: [start, end],
        documentId,
      }]);

      add(OperationType.Insert, textIndex(content.length, content.length), { payload: author });

      if (content.length > 0) {
        add(OperationType.Delete, textIndex(0, 1), { payload: content.slice(0, 1) });
        add(OperationType.Modify, textIndex(0, 1), {
          payload: { tool: 'bold' },
          prevPayload: null,
        });
      }
    }
  });

  add(OperationType.Modify, Index.pluginData(0, pluginName, 'color', documentId), {
    payload: author,
    prevPayload: undefined,
  });
  add(OperationType.Delete, Index.block(0, documentId), { payload: [blocks[0]] });

  [0, 1].forEach(blockIndex => add(OperationType.Insert, Index.block(blockIndex, documentId), {
    payload: [blockWithData({ by: author }, `by-${author}-${blocks.length}`)],
  }));

  return operations;
}

/**
 * Checks if every operation changes text, these pairs are checked separately
 * @param operations - operations to check
 */
function areTextOperations(...operations: Operation[]): boolean {
  return operations.every(({ index }) => index instanceof TextIndex);
}

/**
 * Checks if undoing or redoing a step would put data over what a collaborator has done after it: written inside of the key, typed at it, or deleted it.
 * Stated on its own, so a mistake in the manager can't hide in the expected result
 * @param step - operation which undoes or redoes the step
 * @param remote - later operation of the collaborator
 */
function isSuperseded(step: Operation, remote: Operation): boolean {
  const [key, remoteKey] = [step, remote].map(({ index }) => 'dataKey' in index ? String(index.dataKey) : undefined);

  if (key === undefined || remoteKey === undefined || step.index instanceof TextIndex || isArrayPosition(key)) {
    return false;
  }

  if (remote.type === OperationType.Delete && remoteKey === key && !(remote.index instanceof TextIndex)) {
    return true;
  }

  return step.type !== OperationType.Delete && (remoteKey.startsWith(`${key}.`) || (remoteKey === key && remote.index instanceof TextIndex));
}

describe('Convergence of every pair with a data operation', () => {
  const blocks = [blockWithData({
    items: ['one', 'two', 'three'].map((content, depth) => ({
      content: text(content),
      depth,
    })),
    values: ['a', 'b', 'c'],
    texts: [text('d'), text('e')],
    rows: [{ cells: ['f', 'g'] }, { cells: ['h'] }],
    meta: {
      url: 'i',
      caption: text('j'),
    },
    metadata: 'k',
    caption: text('l'),
  })];

  it('should give the same document in both orders', () => {
    const failures: string[] = [];
    let checked = 0;

    for (const a of everyDataOperation(blocks, 'a')) {
      for (const b of everyDataOperation(blocks, 'b')) {
        if (areTextOperations(a, b)) {
          continue;
        }

        const aFirst = dataSnapshot(applyAll(blocks, [a, b.transform(a)]));
        const bFirst = dataSnapshot(applyAll(blocks, [b, a.transform(b, true)]));

        checked++;

        if (aFirst !== bFirst) {
          failures.push(`${describeOperations(a, b)}: ${aFirst} !== ${bFirst}`);
        }
      }
    }

    expect(failures.slice(0, 10)).toEqual([]);
    expect(checked).toBeGreaterThan(8000);
  });

  it('should undo an operation the same way before and after any remote one', () => {
    const failures: string[] = [];
    let checked = 0;

    for (const local of everyDataOperation(blocks, 'a', true)) {
      const current = applyAll(blocks, [local]).blocks;
      const undo = local.inverse();

      /**
       * Inserting a block moves the block with the data, it is covered by the operations on blocks
       */
      if (current[0]?.id !== blocks[0].id) {
        continue;
      }

      for (const remote of everyDataOperation(current, 'b')) {
        if (areTextOperations(local, remote)) {
          continue;
        }

        const manager = new UndoRedoManager();

        manager.put(local);
        manager.transformStacks(remote);

        const rebased = takeStep(manager, 'undo');
        const actual = dataSnapshot(applyAll(current, rebased === undefined ? [remote] : [remote, rebased]));
        const expected = dataSnapshot(applyAll(current, isSuperseded(undo, remote) ? [remote] : [undo, remote.transform(undo)]));

        checked++;

        if (actual !== expected) {
          failures.push(`${describeOperations(local, remote)}: ${actual} !== ${expected}`);
        }
      }
    }

    expect(failures.slice(0, 10)).toEqual([]);
    expect(checked).toBeGreaterThan(5000);
  });

  it('should undo and redo two steps the same way before and after any remote operation', () => {
    const initial = [blockWithData({
      items: ['a', { depth: 0 }],
      meta: { url: 'b' },
    })];
    const failures: string[] = [];
    let checked = 0;

    /**
     * Compares applying `remote` and then the rebased steps with applying the original steps and then `remote` carried past them
     * @param document - blocks both sides start from
     * @param remote - remote operation
     * @param take - returns the next step of the stack
     * @param original - steps the stack would return without the remote operation
     */
    const compare = (document: BlockNodeSerialized[], remote: Operation, take: () => Operation | undefined, original: Operation[]): void => {
      /**
       * Steps which are dropped for the collaborator's change have their own spec below
       */
      if (isSuperseded(original[0], remote) || isSuperseded(original[1], remote.transform(original[0]))) {
        return;
      }

      const rebased = [take(), take()].filter(step => step !== undefined);
      const carried = original.reduce((result, step) => result.transform(step), remote);
      const actual = dataSnapshot(applyAll(document, [remote, ...rebased]));
      const expected = dataSnapshot(applyAll(document, [...original, carried]));

      checked++;

      if (actual !== expected) {
        failures.push(`${describeOperations(remote, ...original)}: ${actual} !== ${expected}`);
      }
    };

    for (const first of everyDataOperation(initial, 'a', true)) {
      const afterFirst = applyAll(initial, [first]).blocks;

      if (afterFirst[0]?.id !== initial[0].id) {
        continue;
      }

      for (const second of everyDataOperation(afterFirst, 'c', true)) {
        const afterSecond = applyAll(afterFirst, [second]).blocks;

        for (const remote of afterSecond[0]?.id === initial[0].id ? everyDataOperation(afterSecond, 'b') : []) {
          const manager = new UndoRedoManager();

          manager.put(first);
          manager.put(second);
          manager.transformStacks(remote);

          compare(afterSecond, remote, () => takeStep(manager, 'undo'), [second.inverse(), first.inverse()]);
        }

        for (const remote of everyDataOperation(initial, 'b')) {
          const manager = new UndoRedoManager();

          manager.put(first);
          manager.put(second);
          takeStep(manager, 'undo');
          takeStep(manager, 'undo');
          manager.transformStacks(remote);

          compare(initial, remote, () => takeStep(manager, 'redo'), [first, second]);
        }
      }
    }

    expect(failures.slice(0, 10)).toEqual([]);
    expect(checked).toBeGreaterThan(5000);
  });

  it('should keep what a collaborator has written or deleted after both steps, unless undo deletes the data it is in', () => {
    const initial = [blockWithData({
      items: ['a', { depth: 0 }],
      meta: { url: 'b' },
      style: 'c',
    })];
    const failures: string[] = [];
    let checked = 0;

    for (const first of everyDataOperation(initial, 'a', true)) {
      const afterFirst = applyAll(initial, [first]).blocks;

      if (afterFirst[0]?.id !== initial[0].id) {
        continue;
      }

      for (const second of everyDataOperation(afterFirst, 'c', true)) {
        const afterSecond = applyAll(afterFirst, [second]).blocks;

        if (afterSecond[0]?.id !== initial[0].id) {
          continue;
        }

        for (const remote of everyDataOperation(afterSecond, 'b')) {
          const key = 'dataKey' in remote.index ? String(remote.index.dataKey) : undefined;

          /**
           * Keys with positions can move, they are covered by the specs above
           */
          if (key === undefined || remote.index instanceof TextIndex || /\d/.test(key)) {
            continue;
          }

          const isInCreated = [first, second].some(({ type, index }) => type === OperationType.Insert
            && 'dataKey' in index && (key === index.dataKey || key.startsWith(`${String(index.dataKey)}.`)));

          if (isInCreated && remote.type !== OperationType.Delete) {
            continue;
          }

          const manager = new UndoRedoManager();

          manager.put(first);
          manager.put(second);
          manager.transformStacks(remote);

          const undone = [takeStep(manager, 'undo'), takeStep(manager, 'undo')].filter(step => step !== undefined);
          const [before, after] = [[remote], [remote, ...undone]]
            .map(operations => JSON.stringify(get(applyAll(afterSecond, operations).blocks[0].data, key)));

          checked++;

          if (before !== after) {
            failures.push(`${describeOperations(first, second, remote)}: ${before} !== ${after}`);
          }
        }
      }
    }

    expect(failures.slice(0, 10)).toEqual([]);
    expect(checked).toBeGreaterThan(1000);
  });
});
