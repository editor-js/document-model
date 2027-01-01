/* eslint-disable @typescript-eslint/no-magic-numbers */
import type { BlockNodeDataSerialized, BlockNodeDataSerializedValue, CoreConfigValidated, DocumentId, ModelEvents } from '@editorjs/sdk';
import { BlockAddedEvent, BlockRemovedEvent, CoreEventType, createDataKey, DataNodeAddedEvent, DataNodeRemovedEvent, EventType, Index, ValueModifiedEvent } from '@editorjs/sdk';
import { EditorJSModel } from '@editorjs/model';
import { jest } from '@jest/globals';
import { createManager } from '../test/mocks/createManager.js';
import { OTClient } from './client/index.js';
import type { CollaborationManager } from './CollaborationManager.js';
import { Operation, OperationType, type SerializedOperation } from './Operation.js';

const user = 'user';
const remoteUser = 'remote';
const documentId = 'document' as DocumentId;

/**
 * Creates an index of a data node in the first block
 * @param key - data key
 */
function at(key: string): Index {
  return Index.data(0, createDataKey(key), documentId);
}

/**
 * Creates serialized text
 * @param value - text
 */
function text(value: string): BlockNodeDataSerializedValue {
  return {
    $t: 't',
    value,
    fragments: [],
  } as unknown;
}

/**
 * Editor connected to a server, which collects sent operations
 */
interface Editor {
  model: EditorJSModel;
  manager: CollaborationManager;

  /**
   * Returns what has been sent since the last call as [type, key, payload]
   */
  takeSent(): unknown[];

  /**
   * Returns data of the first block the way it is saved
   */
  data(): unknown;

  /**
   * Applies an operation of another user
   */
  receive(type: OperationType, key: string, payload: unknown): void;
}

/**
 * Creates an editor with one block
 * @param data - data of the block
 */
async function createEditor(data: Record<string, unknown>): Promise<Editor> {
  const model = new EditorJSModel(user, { identifier: documentId });

  model.initializeDocument({
    blocks: [{
      name: 'list',
      data: data as BlockNodeDataSerialized,
    }],
  });

  const { manager, eventBus } = createManager({
    userId: user,
    documentId,
    collaborationServer: 'ws://test.invalid',
  } as unknown as CoreConfigValidated, model);

  eventBus.dispatchEvent(new CustomEvent(`core:${CoreEventType.Ready}`));
  await Promise.resolve();

  const send = jest.mocked(OTClient.prototype.send);

  send.mockClear();

  return {
    model,
    manager,
    takeSent: () => {
      const sent = send.mock.calls.map(([operation]) => [
        operation.type,
        (operation.index as unknown as { dataKey?: string }).dataKey,
        operation.data.payload,
      ]);

      send.mockClear();

      return sent;
    },
    data: () => JSON.parse(JSON.stringify(model.serialized.blocks[0].data)) as unknown,
    receive: (type, key, payload) => manager.applyOperation(new Operation(type, at(key), { payload } as Operation['data'], remoteUser)),
  };
}

describe('CollaborationManager with data operations', () => {
  beforeAll(() => {
    /**
     * The model dispatches initialization events in microtasks
     */
    jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
    jest.spyOn(OTClient.prototype, 'connectDocument').mockResolvedValue(undefined);
    jest.spyOn(OTClient.prototype, 'send').mockResolvedValue(undefined);
  });

  afterAll(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('sending', () => {
    it('should send a value change', async () => {
      const { model, takeSent } = await createEditor({ items: [{ checked: false }] });
      const send = jest.mocked(OTClient.prototype.send);

      model.updateValue(user, 0, createDataKey('items.0.checked'), true);

      expect(send.mock.calls[0][0].serialize()).toEqual({
        type: OperationType.Modify,
        index: at('items.0.checked').serialize(),
        data: {
          payload: true,
          prevPayload: false,
        },
        userId: user,
        rev: undefined,
      });
      expect(takeSent()).toHaveLength(1);
    });

    it('should send an added and a removed node', async () => {
      const { model, takeSent } = await createEditor({ items: ['a'] });

      model.createDataNode(user, 0, 'items.1', { depth: 0 });
      model.removeDataNode(user, 0, 'items.0');

      expect(takeSent()).toEqual([
        [OperationType.Insert, 'items.1', [{ depth: 0 }]],
        [OperationType.Delete, 'items.0', ['a']],
      ]);
    });

    it('should send an empty payload for a node which holds undefined, and create the same node on a peer', async () => {
      const { model, takeSent } = await createEditor({});
      const peer = await createEditor({});
      const send = jest.mocked(OTClient.prototype.send);

      model.createDataNode(user, 0, 'caption', undefined as unknown);

      const received = Operation.from(JSON.parse(JSON.stringify(send.mock.calls[0][0].serialize())) as SerializedOperation);

      expect(takeSent()).toEqual([[OperationType.Insert, 'caption', []]]);

      peer.manager.applyOperation(received);

      expect(Object.entries(peer.model.serialized.blocks[0].data)).toEqual([['caption', undefined]]);
    });

    it('should not send or record nodes which are created with their block', async () => {
      const { model, manager, takeSent } = await createEditor({});

      model.addBlock(user, {
        name: 'list',
        data: { style: 'ordered' },
      });
      await Promise.resolve();

      expect(takeSent()).toEqual([[OperationType.Insert, undefined, [expect.objectContaining({ name: 'list' })]]]);

      manager.undo();

      expect(model.length).toBe(1);
    });

    it.each([user, remoteUser])('should not send or record an input which a tool creates when %s adds its block', async (author) => {
      const { model, manager, takeSent } = await createEditor({ a: 0 });

      model.addEventListener(EventType.Changed, (event: ModelEvents) => {
        if (event instanceof BlockAddedEvent) {
          model.createDataNode(user, 1, 'text', text(''), true);
        }
      });
      model.addBlock(author, {
        name: 'paragraph',
        data: {},
      }, 1);

      expect(takeSent()).toHaveLength(author === user ? 1 : 0);

      manager.undo();

      expect(model.length).toBe(author === user ? 1 : 2);
      expect(takeSent()).toHaveLength(author === user ? 1 : 0);
    });

    it('should keep the redo stack and send nothing when a tool reacts to a remote change', async () => {
      const { model, manager, takeSent, receive, data } = await createEditor({
        style: 'ordered',
        items: [{ depth: 0 }],
      });

      model.addEventListener(EventType.Changed, (event: ModelEvents) => {
        if (event instanceof ValueModifiedEvent && event.detail.index.dataKey === createDataKey('style')) {
          model.createDataNode(user, 0, 'items.0.checked', false, true);
        }
      });
      model.updateValue(user, 0, createDataKey('items.0.depth'), 1);
      manager.undo();
      takeSent();

      receive(OperationType.Modify, 'style', 'checklist');

      expect(takeSent()).toEqual([]);

      manager.redo();

      expect(data()).toEqual({
        style: 'checklist',
        items: [{
          depth: 1,
          checked: false,
        }],
      });

      manager.undo();
      manager.undo();

      expect(data()).toEqual({
        style: 'checklist',
        items: [{
          depth: 0,
          checked: false,
        }],
      });
    });

    describe.each([user, remoteUser])('data a tool creates when %s changes the style', (author) => {
      const data = {
        style: 'ordered',
        items: [{ depth: 0 }],
      };

      /**
       * Changes the style as the author while a tool of the local user listens to it
       * @param listener - what the tool does
       */
      const changeStyle = async (listener: (model: EditorJSModel) => void): Promise<Editor> => {
        const editor = await createEditor(data);

        editor.model.addEventListener(EventType.Changed, (event: ModelEvents) => {
          if (event instanceof ValueModifiedEvent && event.detail.data.value === 'checklist') {
            listener(editor.model);
          }
        });

        if (author === user) {
          editor.model.updateValue(user, 0, createDataKey('style'), 'checklist');
        } else {
          editor.receive(OperationType.Modify, 'style', 'checklist');
        }

        return editor;
      };
      const styleChange = author === user ? [[OperationType.Modify, 'style', 'checklist']] : [];

      it('should not be sent or recorded if it is a default', async () => {
        const { manager, takeSent, data: getData } = await changeStyle(model => model.createDataNode(user, 0, 'items.0.checked', false, true));

        expect(takeSent()).toEqual(styleChange);

        manager.undo();

        expect(getData()).toEqual({
          style: author === user ? 'ordered' : 'checklist',
          items: [{
            depth: 0,
            checked: false,
          }],
        });
      });

      it('should be sent and recorded if it is not a default', async () => {
        const { manager, takeSent, data: getData } = await changeStyle(model => model.createDataNode(user, 0, 'items.1', { depth: 0 }));

        expect(takeSent()).toContainEqual([OperationType.Insert, 'items.1', [{ depth: 0 }]]);

        manager.undo();
        manager.undo();

        expect(getData()).toEqual({
          ...data,
          style: author === user ? 'ordered' : 'checklist',
        });
      });
    });

    it('should send a change of a default key', async () => {
      const { model, manager, takeSent, data } = await createEditor({});

      model.createDataNode(user, 0, 'checked', false, true);
      model.updateValue(user, 0, createDataKey('checked'), true);

      expect(takeSent()).toEqual([[OperationType.Modify, 'checked', true]]);

      manager.undo();

      expect(takeSent()).toEqual([[OperationType.Modify, 'checked', false]]);
      expect(data()).toEqual({ checked: false });
    });

    it('should not send a key which a tool creates when it receives the data of a remote block', async () => {
      const { model, manager, takeSent } = await createEditor({});

      model.addEventListener(EventType.Changed, (event: ModelEvents) => {
        if (event instanceof DataNodeAddedEvent && event.detail.index.dataKey === createDataKey('style')) {
          model.createDataNode(user, event.detail.index.blockIndex, 'start', 1, true);
        }
      });
      manager.applyOperation(new Operation(OperationType.Insert, Index.block(1, documentId), {
        payload: [{
          name: 'list',
          data: { style: 'ordered' },
        }],
      }, remoteUser));
      await Promise.resolve();

      expect(model.serialized.blocks[1].data).toEqual({
        style: 'ordered',
        start: 1,
      });
      expect(takeSent()).toEqual([]);
    });

    it('should keep undefined values through serialization of an operation', () => {
      const operation = new Operation(OperationType.Modify, at('checked'), {
        payload: true,
        prevPayload: undefined,
      }, user, 0);
      const restored = Operation.from(JSON.parse(JSON.stringify(operation.serialize())) as SerializedOperation<OperationType.Modify>);

      expect(restored.data.payload).toBe(true);
      expect(restored.data.prevPayload).toBeUndefined();
      expect(restored.inverse().data.payload).toBeUndefined();
    });
  });

  describe('undo and redo', () => {
    it('should undo and redo a value change', async () => {
      const { model, manager, takeSent, data } = await createEditor({ items: [{ depth: 0 }] });

      model.updateValue(user, 0, createDataKey('items.0.depth'), 1);
      takeSent();
      manager.undo();

      expect(data()).toEqual({ items: [{ depth: 0 }] });
      expect(takeSent()).toEqual([[OperationType.Modify, 'items.0.depth', 0]]);

      manager.redo();

      expect(data()).toEqual({ items: [{ depth: 1 }] });
      expect(takeSent()).toEqual([[OperationType.Modify, 'items.0.depth', 1]]);
    });

    it('should undo the first change of an optional value', async () => {
      const { model, manager, data } = await createEditor({ items: [{ depth: 0 }] });

      model.updateValue(user, 0, createDataKey('items.0.checked'), true);
      manager.undo();

      expect(data()).toEqual({ items: [{ depth: 0 }] });
    });

    it('should undo and redo inserting an element', async () => {
      const { model, manager, data } = await createEditor({ items: [text('a'), text('b')] });

      model.createDataNode(user, 0, 'items.1', text('new'));
      manager.undo();

      expect(data()).toEqual({ items: [text('a'), text('b')] });

      manager.redo();

      expect(data()).toEqual({ items: [text('a'), text('new'), text('b')] });
    });

    it('should undo and redo removing an element with its text', async () => {
      const { model, manager, data } = await createEditor({ items: [{ content: text('a') }, { content: text('b') }] });

      model.removeDataNode(user, 0, 'items.0');
      manager.undo();

      expect(data()).toEqual({ items: [{ content: text('a') }, { content: text('b') }] });

      manager.redo();

      expect(data()).toEqual({ items: [{ content: text('b') }] });
    });

    it('should make each data operation its own step', async () => {
      const { model, manager, data } = await createEditor({ a: 0 });

      model.updateValue(user, 0, createDataKey('a'), 1);
      model.updateValue(user, 0, createDataKey('a'), 2);
      manager.undo();

      expect(data()).toEqual({ a: 1 });
    });

    it('should follow an element moved by a remote insert', async () => {
      const { model, manager, receive, data } = await createEditor({ items: [{ checked: false }] });

      model.updateValue(user, 0, createDataKey('items.0.checked'), true);
      receive(OperationType.Insert, 'items.0', [{ checked: true }]);
      manager.undo();

      expect(data()).toEqual({ items: [{ checked: true }, { checked: false }] });
    });

    it('should undo what a tool has changed in response to a remote insert', async () => {
      const { model, manager, receive, data } = await createEditor({ items: ['a', 'b'] });
      let isDone = false;

      model.addEventListener(EventType.Changed, (event: ModelEvents) => {
        if (!isDone && event instanceof DataNodeAddedEvent) {
          isDone = true;
          model.createDataNode(user, 0, 'items.1', 'tool');
        }
      });
      receive(OperationType.Insert, 'items.0', ['remote']);

      expect(data()).toEqual({ items: ['remote', 'tool', 'a', 'b'] });

      manager.undo();

      expect(data()).toEqual({ items: ['remote', 'a', 'b'] });
    });

    it('should undo two inserts after a remote one between them', async () => {
      const { model, manager, receive, data } = await createEditor({ items: [] });

      model.createDataNode(user, 0, 'items.0', 'L1');
      model.createDataNode(user, 0, 'items.0', 'L2');
      receive(OperationType.Insert, 'items.1', ['R']);

      expect(data()).toEqual({ items: ['L2', 'R', 'L1'] });

      manager.undo();

      expect(data()).toEqual({ items: ['R', 'L1'] });

      manager.undo();

      expect(data()).toEqual({ items: ['R'] });
    });

    it('should not undo changes of a value which a collaborator has overwritten', async () => {
      const { model, manager, takeSent, receive, data } = await createEditor({ depth: 0 });

      model.updateValue(user, 0, createDataKey('depth'), 1);
      model.updateValue(user, 0, createDataKey('depth'), 2);
      receive(OperationType.Modify, 'depth', 5);
      takeSent();
      manager.undo();
      manager.undo();

      expect(data()).toEqual({ depth: 5 });
      expect(takeSent()).toEqual([]);
    });

    it('should not undo a delete after a collaborator has created the key again', async () => {
      const { model, manager, takeSent, receive, data } = await createEditor({ meta: { url: 'a' } });

      model.removeDataNode(user, 0, 'meta');
      receive(OperationType.Insert, 'meta', [{ url: 'remote' }]);
      takeSent();
      manager.undo();

      expect(data()).toEqual({ meta: { url: 'remote' } });
      expect(takeSent()).toEqual([]);
    });

    it('should rebase steps at, under and outside of a key which a collaborator replaces', async () => {
      const { model, manager, takeSent, receive, data } = await createEditor({
        meta: { url: 'a' },
        depth: 0,
      });

      model.updateValue(user, 0, createDataKey('depth'), 1);
      model.updateValue(user, 0, createDataKey('meta.url'), 'b');
      model.removeDataNode(user, 0, 'meta');
      model.createDataNode(user, 0, 'meta', { url: 'c' });
      receive(OperationType.Insert, 'meta', [{ url: 'remote' }]);
      takeSent();
      manager.undo();

      expect(takeSent()).toEqual([[OperationType.Modify, 'depth', 0]]);

      manager.undo();

      expect(takeSent()).toEqual([]);
      expect(data()).toEqual({
        meta: { url: 'remote' },
        depth: 0,
      });
    });

    it('should undo and redo a local replace in two steps', async () => {
      const { model, manager, takeSent, data } = await createEditor({ meta: { url: 'a' } });

      model.insertData(user, at('meta'), { url: 'b' });

      expect(takeSent()).toEqual([
        [OperationType.Delete, 'meta', [{ url: 'a' }]],
        [OperationType.Insert, 'meta', [{ url: 'b' }]],
      ]);

      manager.undo();
      manager.undo();

      expect(data()).toEqual({ meta: { url: 'a' } });
      expect(takeSent()).toEqual([
        [OperationType.Delete, 'meta', [{ url: 'b' }]],
        [OperationType.Insert, 'meta', [{ url: 'a' }]],
      ]);

      manager.redo();
      manager.redo();

      expect(data()).toEqual({ meta: { url: 'b' } });
    });

    describe('after a later change of a collaborator', () => {
      type Change = [type: OperationType, key: string, payload: unknown];

      const initial = {
        meta: { url: 'original' },
        caption: text('original'),
        style: 'original',
        items: [{ depth: 0 }],
      };

      it.each([
        [
          'a change inside of a key which the user has deleted',
          model => model.removeDataNode(user, 0, 'meta'),
          [OperationType.Modify, 'meta.url', 'remote'],
          { meta: { url: 'remote' } },
        ],
        [
          'another member of a key which the user has deleted',
          model => model.removeDataNode(user, 0, 'meta'),
          [OperationType.Insert, 'meta.title', ['remote']],
          { meta: { title: 'remote' } },
        ],
        [
          'an element of an array which the user has deleted',
          model => model.removeDataNode(user, 0, 'items'),
          [OperationType.Insert, 'items.0', [{ depth: 5 }]],
          { items: [{ depth: 5 }] },
        ],
        [
          'deleting a value which the user has changed',
          model => model.updateValue(user, 0, createDataKey('style'), 'local'),
          [OperationType.Delete, 'style', ['local']],
          { style: undefined },
        ],
        [
          'deleting a value which the user has changed twice',
          (model) => {
            model.updateValue(user, 0, createDataKey('style'), 'first');
            model.updateValue(user, 0, createDataKey('style'), 'second');
          },
          [OperationType.Delete, 'style', ['second']],
          { style: undefined },
        ],
        [
          'deleting a key which the user has replaced',
          model => model.insertData(user, at('meta'), { url: 'local' }),
          [OperationType.Delete, 'meta', [{ url: 'local' }]],
          { meta: undefined },
        ],
        [
          'a change inside of a key which the user has changed and then deleted',
          (model) => {
            model.updateValue(user, 0, createDataKey('meta.url'), 'local');
            model.removeDataNode(user, 0, 'meta');
          },
          [OperationType.Modify, 'meta.url', 'remote'],
          { meta: { url: 'remote' } },
        ],
      ] as [string, (model: EditorJSModel) => void, Change, Record<string, unknown>][])('should keep %s', async (_name, edit, change, expected) => {
        const { model, manager, receive, data, takeSent } = await createEditor(initial);

        edit(model);
        receive(...change);
        takeSent();
        manager.undo();
        manager.undo();

        expect(data()).toEqual(JSON.parse(JSON.stringify({
          ...initial,
          ...expected,
        })));
        expect(takeSent()).toEqual([]);
      });

      it('should keep text typed at a key which the user has deleted', async () => {
        const { model, manager, data } = await createEditor({ caption: text('original') });

        model.removeDataNode(user, 0, 'caption');
        manager.applyOperation(new Operation(OperationType.Insert, Index.text([{
          blockIndex: 0,
          dataKey: createDataKey('caption'),
          textRange: [0, 0],
          documentId,
        }]), { payload: 'remote' }, remoteUser));
        manager.undo();

        expect(data()).toEqual({ caption: text('remote') });
      });

      it('should still undo changes of other keys', async () => {
        const { model, manager, receive, data } = await createEditor(initial);

        model.updateValue(user, 0, createDataKey('items.0.depth'), 1);
        model.removeDataNode(user, 0, 'meta');
        receive(OperationType.Insert, 'meta.title', ['remote']);
        manager.undo();

        expect(data()).toEqual({
          ...initial,
          meta: { title: 'remote' },
        });
      });

      it('should not write data of older changes into a key which the collaborator has created again', async () => {
        const { model, manager, receive, data, takeSent } = await createEditor({ meta: { title: 'original' } });

        model.updateValue(user, 0, createDataKey('meta.title'), 'local');
        model.removeDataNode(user, 0, 'meta');
        receive(OperationType.Insert, 'meta.url', ['remote']);
        takeSent();
        manager.undo();
        manager.undo();

        expect(data()).toEqual({ meta: { url: 'remote' } });
        expect(takeSent()).toEqual([]);
      });

      it('should keep an object which the collaborator has created at a key registered without data', async () => {
        const { model, manager, receive, data } = await createEditor({});

        model.createDataNode(user, 0, 'meta', undefined);
        receive(OperationType.Insert, 'meta.url', ['remote']);
        manager.undo();

        expect(data()).toEqual({ meta: { url: 'remote' } });
      });

      it('should keep data which the collaborator has written again unchanged', async () => {
        const { model, manager, receive, data, takeSent } = await createEditor({});

        model.createDataNode(user, 0, 'meta', { url: 'same' });
        receive(OperationType.Insert, 'meta', [{ url: 'same' }]);
        takeSent();
        manager.undo();

        expect(data()).toEqual({ meta: { url: 'same' } });
        expect(takeSent()).toEqual([]);
      });

      it('should still undo a change when a collaborator changes the same key in another block', async () => {
        const { model, manager, takeSent, data } = await createEditor(initial);

        model.addBlock(remoteUser, {
          name: 'list',
          data: initial as unknown as BlockNodeDataSerialized,
        });
        await Promise.resolve();
        model.removeDataNode(user, 0, 'meta');
        manager.applyOperation(new Operation(OperationType.Modify, Index.data(1, createDataKey('meta.url'), documentId), {
          payload: 'remote',
          prevPayload: 'original',
        }, remoteUser));
        takeSent();
        manager.undo();

        expect(data()).toEqual(initial);
        expect(takeSent()).toEqual([[OperationType.Insert, 'meta', [{ url: 'original' }]]]);
      });

      it('should not redo a change of a key which a collaborator has deleted', async () => {
        const { model, manager, receive, data } = await createEditor({ style: 'original' });

        model.updateValue(user, 0, createDataKey('style'), 'local');
        manager.undo();
        receive(OperationType.Delete, 'style', ['original']);
        manager.redo();

        expect(data()).toEqual({});
      });
    });

    describe('a step repeated after a collaborator has changed what it adds', () => {
      const captionAt = (position: number): Index => Index.text([{
        blockIndex: 0,
        dataKey: createDataKey('caption'),
        textRange: [position, position],
        documentId,
      }]);

      it('should keep the change when the creation of a key is undone and redone', async () => {
        const { model, manager, data } = await createEditor({});

        model.createDataNode(user, 0, 'caption', text('ab'));
        model.insertText(user, 0, createDataKey('caption'), 'X', 2);
        manager.applyOperation(new Operation(OperationType.Insert, captionAt(0), { payload: 'BBBB' }, remoteUser));

        for (let round = 0; round < 2; round++) {
          manager.undo();
          manager.undo();

          expect(data()).toEqual({});

          manager.redo();
          manager.redo();

          expect(data()).toEqual({ caption: text('BBBBabX') });
        }
      });

      it('should keep the change when the removal of a key is redone and undone', async () => {
        const { model, manager, receive, data } = await createEditor({ meta: { url: 'original' } });

        model.removeDataNode(user, 0, 'meta');
        manager.undo();
        receive(OperationType.Modify, 'meta.url', 'remote');
        manager.redo();
        manager.undo();

        expect(data()).toEqual({ meta: { url: 'remote' } });
      });

      it('should keep the change when adding a block is undone and redone', async () => {
        const { model, manager } = await createEditor({});

        model.addBlock(user, {
          name: 'paragraph',
          data: { caption: text('ab') } as unknown as BlockNodeDataSerialized,
        }, 0);
        model.insertText(user, 0, createDataKey('caption'), 'X', 2);
        manager.applyOperation(new Operation(OperationType.Insert, captionAt(0), { payload: 'BBBB' }, remoteUser));
        manager.undo();
        manager.undo();

        expect(model.length).toBe(1);

        manager.redo();
        manager.redo();

        expect(model.getText(0, createDataKey('caption'))).toBe('BBBBabX');
      });

      it('should not take what a listener removes at the same position', async () => {
        const { model, manager, data } = await createEditor({ items: ['next'] });

        model.createDataNode(user, 0, 'items.0', 'own');

        let isDone = false;

        model.addEventListener(EventType.Changed, (event: ModelEvents) => {
          if (!isDone && event instanceof DataNodeRemovedEvent) {
            isDone = true;
            model.removeDataNode(user, 0, 'items.0');
          }
        });
        manager.undo();
        manager.redo();

        expect(data()).toEqual({ items: ['own'] });
      });
    });

    it('should not create a key of a tool again when both the element and the key are redone', async () => {
      const { model, manager, takeSent, data } = await createEditor({ items: [] });

      model.addEventListener(EventType.Changed, (event: ModelEvents) => {
        if (event instanceof DataNodeAddedEvent && event.detail.index.dataKey === 'items.0' && model.getDataNode(0, 'items.0.checked') === undefined) {
          model.createDataNode(user, 0, 'items.0.checked', false);
        }
      });
      model.createDataNode(user, 0, 'items.0', { depth: 0 });
      manager.undo();
      manager.undo();
      manager.redo();
      takeSent();
      manager.redo();

      expect(takeSent()).toEqual([]);
      expect(data()).toEqual({
        items: [{
          depth: 0,
          checked: false,
        }],
      });
    });

    it('should record changes after an undo has failed', async () => {
      const { model, manager, data } = await createEditor({ depth: 0 });

      model.updateValue(user, 0, createDataKey('depth'), 1);

      const modifyData = jest.spyOn(model, 'modifyData').mockImplementationOnce(() => {
        throw new Error('failed');
      });

      expect(() => manager.undo()).toThrow('failed');

      modifyData.mockRestore();
      model.updateValue(user, 0, createDataKey('depth'), 2);
      manager.undo();

      expect(data()).toEqual({ depth: 1 });
    });
  });
});
