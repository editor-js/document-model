import type {
  BlockNodeDataSerialized, BlockNodeDataSerializedValue, DocumentId, ModelEvents,
  DataNodeRemovedEvent
} from '@editorjs/model-types';
import {
  BlockAddedEvent,
  BlockChildType,
  BlockRemovedEvent,
  createDataKey,
  createPluginDataName,
  DataNodeAddedEvent,
  EventType,
  Index,
  NODE_TYPE_HIDDEN_PROP,
  PluginDataModifiedEvent,
  TextAddedEvent,
  ValueModifiedEvent
} from '@editorjs/model-types';
import { EditorJSModel } from './EditorJSModel.js';
import { AlreadyExistingKeyError } from './entities/BlockNode/errors/AlreadyExistingKeyError.js';
import { InvalidParentError } from './entities/BlockNode/errors/InvalidParentError.js';

const user = 'user';
const remoteUser = 'remote';
const bracketKey = 'items[0]';

/**
 * Creates serialized text
 * @param value - text
 */
function text(value: string): BlockNodeDataSerializedValue {
  return {
    [NODE_TYPE_HIDDEN_PROP]: BlockChildType.Text,
    value,
    fragments: [],
  } as BlockNodeDataSerializedValue;
}

/**
 * Creates a model with one block per passed data, and collects its events after they are created
 * @param blocks - data of the blocks
 */
async function createModel(...blocks: BlockNodeDataSerialized[]): Promise<{
  model: EditorJSModel;
  events: ModelEvents[];
}> {
  const model = new EditorJSModel(user, { identifier: 'doc' as DocumentId });
  const events: ModelEvents[] = [];

  model.initializeDocument({
    blocks: blocks.map(data => ({
      name: 'tool',
      data,
    })),
  });

  await Promise.resolve();

  model.addEventListener(EventType.Changed, (event: ModelEvents) => {
    events.push(event);
  });

  return {
    model,
    events,
  };
}

/**
 * Returns classes of the events
 * @param events - events to describe
 */
function kinds(events: ModelEvents[]): string[] {
  return events.map(event => event.constructor.name);
}

/**
 * Returns the events which add the passed key
 * @param events - events to search
 * @param key - data key
 */
function added(events: ModelEvents[], key: string): DataNodeAddedEvent[] {
  return events
    .filter((event): event is DataNodeAddedEvent => event instanceof DataNodeAddedEvent)
    .filter(event => event.detail.index.dataKey === createDataKey(key));
}

/**
 * Calls the listener once on the first event which matches
 * @param model - model to listen to
 * @param matches - checks if the event is the one to react to
 * @param listener - function to call
 */
function reactOnce(model: EditorJSModel, matches: (event: ModelEvents) => boolean, listener: (event: ModelEvents) => void): void {
  let isDone = false;

  model.addEventListener(EventType.Changed, (event: ModelEvents) => {
    if (isDone || !matches(event)) {
      return;
    }

    isDone = true;
    listener(event);
  });
}

describe('[Integration tests] Data nodes', () => {
  describe('event attribution', () => {
    it('should dispatch an explicit data node creation synchronously with its author', async () => {
      const { model, events } = await createModel({ items: [] });

      model.createDataNode('user-1', 0, 'items.0', { depth: 0 });

      expect(events).toHaveLength(1);
      expect(events[0]).toBeInstanceOf(DataNodeAddedEvent);
      expect(events[0].detail).toEqual(expect.objectContaining({
        userId: 'user-1',
        data: { depth: 0 },
        isInitialization: false,
      }));
      expect(events[0].detail.index.serialize()).toBe(Index.data(0, createDataKey('items.0'), 'doc' as DocumentId).serialize());
    });

    it('should mark data nodes created while a block is constructed, after the block is added', async () => {
      const { model, events } = await createModel();

      model.addBlock(user, {
        name: 'list',
        data: {
          style: 'ordered',
          items: [],
        },
      });

      expect(kinds(events)).toEqual(['BlockAddedEvent']);

      await Promise.resolve();

      expect(kinds(events)).toEqual(['BlockAddedEvent', 'DataNodeAddedEvent', 'DataNodeAddedEvent']);
      expect(added(events, 'style')[0].detail.isInitialization).toBe(true);
      expect(added(events, 'items')[0].detail.isInitialization).toBe(true);
    });

    it('should keep data and author of text, value and plugin data events at every level', async () => {
      const { model, events } = await createModel({
        text: text('a'),
        depth: 0,
      });
      const documentEvents: ModelEvents[] = [];

      model.devModeGetDocument().addEventListener(EventType.Changed, event => documentEvents.push(event));

      model.insertText('user-1', 0, createDataKey('text'), 'b', 1);
      model.updateValue('user-1', 0, createDataKey('depth'), 1);
      model.updatePluginData('user-1', 0, createPluginDataName('anchors'), { id: 'x' });
      model.createDataNode('user-1', 0, 'checked', true);

      [events, documentEvents].forEach((received) => {
        expect(received.map(event => [event.constructor, event.detail.data, event.detail.userId])).toEqual([
          [TextAddedEvent, 'b', 'user-1'],
          [ValueModifiedEvent, {
            value: 1,
            previous: 0,
          }, 'user-1'],
          [PluginDataModifiedEvent, {
            value: 'x',
            previous: undefined,
          }, 'user-1'],
          [DataNodeAddedEvent, true, 'user-1'],
        ]);
      });
    });
  });

  describe('default keys', () => {
    it.each([
      ['a default', true],
      ['any other data', false],
    ])('should report whether the node holds %s, with its author', async (_name, isInitialization) => {
      const { model, events } = await createModel({});

      model.createDataNode(user, 0, 'checked', false, isInitialization);

      const [event] = added(events, 'checked');

      expect(event.detail.isInitialization).toBe(isInitialization);
      expect(event.detail.userId).toBe(user);
    });

    it('should be marked and belong to the local user when a tool registers them during a change of another user', async () => {
      const { model, events } = await createModel({ style: 'ordered' });

      reactOnce(model, event => event instanceof ValueModifiedEvent, () => model.createDataNode(user, 0, 'checked', false, true));
      model.updateValue(remoteUser, 0, createDataKey('style'), 'checklist');

      const [event] = added(events, 'checked');

      expect(event.detail.isInitialization).toBe(true);
      expect(event.detail.userId).toBe(user);
    });

    it.each([
      ['a block is added', (event: ModelEvents) => event instanceof BlockAddedEvent],
      ['its initial data is reported', (event: ModelEvents) => event instanceof DataNodeAddedEvent],
    ])('should not mark other nodes created while %s', async (_name, matches) => {
      const { model, events } = await createModel();

      reactOnce(model, matches, () => model.createDataNode(user, 0, 'checked', true));
      model.addBlock(remoteUser, {
        name: 'list',
        data: { style: 'checklist' },
      });
      await Promise.resolve();

      expect(added(events, 'checked')[0].detail.isInitialization).toBe(false);
      expect(added(events, 'style')[0].detail.isInitialization).toBe(true);
    });

    it.each([
      ['an element', {}, 'items.0', { depth: 0 }],
      ['an element of an existing array', { items: ['a'] }, 'items.1', 'b'],
      ['an element before an existing one', { items: ['a'] }, 'items.0', 'b'],
      ['a key inside of a missing element', {}, 'items.0.content', text('')],
      ['an array with elements', {}, 'items', ['a']],
      ['an object with such an array', {}, 'meta', { rows: [{ cells: ['a'] }] }],
      ['a text which is not empty', {}, 'title', text('Untitled')],
    ])('should be rejected if they add %s', async (_name, data, key, value) => {
      const { model, events } = await createModel(data as BlockNodeDataSerialized);

      expect(() => model.createDataNode(user, 0, key, value, true)).toThrow(`Can't create "${key}" as a default`);
      expect(model.serialized.blocks[0].data).toEqual(data);
      expect(events).toEqual([]);
    });

    it.each([
      ['a key in an existing element', { items: [{ depth: 0 }] }, 'items.0.checked', false],
      ['an empty text', {}, 'title', text('')],
      ['an empty array', {}, 'items', []],
      ['a key of digits outside of an array', {}, '0', 'a'],
      ['an array which is a single value', {}, 'tags', {
        $t: 'v',
        list: ['a'],
      }],
    ])('can be %s', async (_name, data, key, value) => {
      const { model, events } = await createModel(data as BlockNodeDataSerialized);

      model.createDataNode(user, 0, key, value, true);

      expect(added(events, key)[0].detail.isInitialization).toBe(true);
    });
  });

  describe('a key holding undefined', () => {
    const key = createDataKey('checked');

    it('should be filled after its first change is undone', async () => {
      const { model, events } = await createModel({});

      model.modifyData(user, Index.data(0, key), {
        value: true,
        previous: undefined,
      });
      model.modifyData(user, Index.data(0, key), {
        value: undefined,
        previous: true,
      });
      model.createDataNode(user, 0, key, false);

      expect(model.serialized.blocks[0].data).toEqual({ checked: false });
      expect(kinds(events)).toEqual(['ValueModifiedEvent', 'ValueModifiedEvent', 'DataNodeAddedEvent']);
    });

    it('should do nothing when it is registered twice without data', async () => {
      const { model, events } = await createModel({});

      model.createDataNode(user, 0, key, undefined as unknown);
      model.createDataNode(user, 0, key, undefined as unknown);

      expect(kinds(events)).toEqual(['DataNodeAddedEvent']);
    });

    it.each([
      ['a value', false],
      ['null', null],
      ['text', text('')],
      ['an object', { a: 1 }],
      ['an array', []],
    ])('should not cover a key which holds %s', async (_name, value) => {
      const { model } = await createModel({ checked: value });

      expect(() => model.createDataNode(user, 0, key, true)).toThrow(AlreadyExistingKeyError);
    });

    it('should still be an element of an array', async () => {
      const { model } = await createModel({ items: [] });

      model.createDataNode(user, 0, 'items.0', undefined as unknown);
      model.createDataNode(user, 0, 'items.0', 'a');

      expect(model.serialized.blocks[0].data).toEqual({ items: ['a', undefined] });
    });
  });

  describe('.modifyData() by a data index', () => {
    it('should set the value', async () => {
      const { model, events } = await createModel({ items: [{ depth: 1 }] });

      model.modifyData(user, Index.data(0, createDataKey('items.0.depth')), {
        value: 0,
        previous: 1,
      });

      expect(model.serialized.blocks[0].data).toEqual({ items: [{ depth: 0 }] });
      expect(kinds(events)).toEqual(['ValueModifiedEvent']);
    });

    it('should keep the node but not save it when the value is set back to undefined', async () => {
      const { model } = await createModel({ a: 1 });
      const index = Index.data(0, createDataKey('checked'));

      model.modifyData(user, index, {
        value: true,
        previous: undefined,
      });
      model.modifyData(user, index, {
        value: undefined,
        previous: true,
      });

      expect(JSON.stringify(model.serialized.blocks[0].data)).toBe('{"a":1}');
      expect(Object.keys(model.serialized.blocks[0].data)).toContain('checked');
    });

    it.each([
      ['an object', { url: 'a' }],
      ['an array', ['a']],
      ['text', text('a')],
    ])('should replace %s with a value', async (_name, value) => {
      const { model, events } = await createModel({ meta: value });

      model.modifyData(user, Index.data(0, createDataKey('meta')), {
        value: 'b',
        previous: undefined,
      });

      expect(model.serialized.blocks[0].data).toEqual({ meta: 'b' });
      expect(kinds(events)).toEqual(['DataNodeRemovedEvent', 'DataNodeAddedEvent']);
      expect(events[1].detail.data).toBe('b');
    });

    it('should make an object one value when it replaces a node', async () => {
      const { model, events } = await createModel({ meta: text('a') });
      const key = createDataKey('meta');
      const serialized = {
        [NODE_TYPE_HIDDEN_PROP]: BlockChildType.Value,
        url: 'a',
      };

      model.modifyData(user, Index.data(0, key), {
        value: { url: 'a' },
        previous: undefined,
      });

      expect(events[1].detail.data).toEqual(serialized);
      expect(model.getDataNode(0, key)).toEqual(serialized);

      model.updateValue(user, 0, key, 'c');

      expect(events.at(-1)).toBeInstanceOf(ValueModifiedEvent);
      expect(events.at(-1)!.detail.index.serialize()).toBe(Index.data(0, key, 'doc' as DocumentId).serialize());
    });

    it('should replace a text element at its position in an array', async () => {
      const { model } = await createModel({ items: [text('a'), text('b')] });

      model.modifyData(user, Index.data(0, createDataKey('items.0')), {
        value: 1,
        previous: undefined,
      });

      expect(model.serialized.blocks[0].data).toEqual({ items: [1, text('b')] });
    });

    it('should keep .updateValue() throwing for a key which does not hold a value', async () => {
      const { model } = await createModel({ meta: text('a') });

      expect(() => model.updateValue(user, 0, createDataKey('meta'), 'b')).toThrow('is not a ValueNode');
    });
  });

  describe('replacing a node while a tool creates its key when it is removed', () => {
    const dataIndex = Index.data(0, createDataKey('meta'), 'doc' as DocumentId);

    it.each([
      ['insertData', { url: 'b' }, { url: 'b' }, (model: EditorJSModel) => model.insertData(remoteUser, dataIndex, { url: 'b' })],
      ['modifyData', 'b', 'b', (model: EditorJSModel) => model.modifyData(remoteUser, dataIndex, {
        value: 'b',
        previous: null,
      })],
    ])('should keep the new data after .%s()', async (_method, data, expected, replace) => {
      const { model, events } = await createModel({ meta: { url: 'a' } });
      const created: boolean[] = [];

      model.addEventListener(EventType.Changed, (event: ModelEvents) => {
        if (event.constructor.name !== 'DataNodeRemovedEvent') {
          return;
        }

        const isMissing = !('meta' in model.serialized.blocks[0].data);

        created.push(isMissing);

        if (isMissing) {
          model.createDataNode(user, 0, 'meta', { url: 'default' });
        }
      });

      expect(() => replace(model)).not.toThrow();
      expect(created).toEqual([false]);
      expect(model.serialized.blocks[0].data).toEqual({ meta: expected });
      expect(events.map(event => [event.constructor.name, event.detail.index.serialize(), event.detail.data])).toEqual([
        ['DataNodeRemovedEvent', dataIndex.serialize(), { url: 'a' }],
        ['DataNodeAddedEvent', dataIndex.serialize(), data],
      ]);
    });
  });

  it('should dispatch initialization events of a block which has already been removed', async () => {
    const { model, events } = await createModel({});

    model.addBlock(user, {
      name: 'tool',
      data: { a: 1 },
    });
    model.removeBlock(user, 1);
    await Promise.resolve();

    expect(kinds(events)).toEqual(['BlockAddedEvent', 'BlockRemovedEvent', 'DataNodeAddedEvent']);
  });

  describe('.insertData() by a data index', () => {
    it('should splice into an array', async () => {
      const { model } = await createModel({ items: [text('a'), text('b')] });

      model.insertData(user, Index.data(0, createDataKey('items.1')), text('x'));

      expect(model.serialized.blocks[0].data).toEqual({ items: [text('a'), text('x'), text('b')] });
    });

    it('should create a missing key', async () => {
      const { model, events } = await createModel({});

      model.insertData(user, Index.data(0, createDataKey('meta')), { url: 'a' });

      expect(model.serialized.blocks[0].data).toEqual({ meta: { url: 'a' } });
      expect(kinds(events)).toEqual(['DataNodeAddedEvent']);
    });

    it('should fill a key which holds undefined', async () => {
      const { model, events } = await createModel({});

      model.updateValue(user, 0, createDataKey('meta'), undefined);
      events.length = 0;
      model.insertData(user, Index.data(0, createDataKey('meta')), { url: 'a' });

      expect(model.serialized.blocks[0].data).toEqual({ meta: { url: 'a' } });
      expect(kinds(events)).toEqual(['DataNodeAddedEvent']);
    });

    it('should replace an existing node', async () => {
      const { model, events } = await createModel({ meta: 'a' });

      model.insertData(user, Index.data(0, createDataKey('meta')), { url: 'b' });

      expect(model.serialized.blocks[0].data).toEqual({ meta: { url: 'b' } });
      expect(kinds(events)).toEqual(['DataNodeRemovedEvent', 'DataNodeAddedEvent']);
      expect((events[0] as DataNodeRemovedEvent).detail.data).toBe('a');
    });
  });

  describe('keys inside of a key which holds undefined', () => {
    const writes: [string, (model: EditorJSModel) => void, BlockNodeDataSerialized][] = [
      ['.createDataNode()', model => model.createDataNode(user, 0, 'meta.url', 'a'), { meta: { url: 'a' } }],
      ['.createDataNode() of an array element', model => model.createDataNode(user, 0, 'meta.0', 'a'), { meta: ['a'] }],
      ['.createDataNode() of a key named as a property of the node', model => model.createDataNode(user, 0, 'meta.value', 'a'), { meta: { value: 'a' } }],
      ['.insertData()', model => model.insertData(user, Index.data(0, createDataKey('meta.url')), 'a'), { meta: { url: 'a' } }],
      ['.updateValue()', model => model.updateValue(user, 0, createDataKey('meta.url'), 'a'), { meta: { url: 'a' } }],
      ['.modifyData()', model => model.modifyData(user, Index.data(0, createDataKey('meta.url')), {
        value: 'a',
        previous: undefined,
      }), { meta: { url: 'a' } }],
      ['.insertText()', model => model.insertText(user, 0, createDataKey('meta.caption'), 'a'), { meta: { caption: text('a') } }],
    ];

    it.each(writes)('should be created by %s, as in a block without that key', async (_name, write, expected) => {
      const { model } = await createModel({});
      const { model: loaded } = await createModel({});

      model.updateValue(user, 0, createDataKey('meta'), undefined);
      write(model);
      write(loaded);

      expect(model.serialized.blocks[0].data).toEqual(expected);
      expect(loaded.serialized.blocks[0].data).toEqual(expected);
    });

    it('should be created with text at the key itself', async () => {
      const { model } = await createModel({});

      model.updateValue(user, 0, createDataKey('caption'), undefined);
      model.insertText(user, 0, createDataKey('caption'), 'a');

      expect(model.serialized.blocks[0].data).toEqual({ caption: text('a') });
    });
  });

  it.each([
    ['a value', 'a'],
    ['null', null],
    ['a text', text('a')],
  ])('should not add data inside of %s', async (_name, meta) => {
    const { model, events } = await createModel({ meta });

    expect(() => model.createDataNode(user, 0, 'meta.url', 'b')).toThrow(InvalidParentError);
    expect(() => model.updateValue(user, 0, createDataKey('meta.url'), 'b')).toThrow(InvalidParentError);
    expect(() => model.insertText(user, 0, createDataKey('meta.url'), 'b')).toThrow(InvalidParentError);
    expect(model.serialized.blocks[0].data).toEqual({ meta });
    expect(events).toEqual([]);
  });

  it.each([
    ['past the end', { items: ['a'] }, 'items.5', 'b', 'items.1', { items: ['a', 'b'] }],
    ['in a missing array', {}, 'items.2', 'b', 'items.0', { items: ['b'] }],
    ['inside of an element past the end', { items: [{ url: 'a' }] }, 'items.3.url', 'b', 'items.1.url', { items: [{ url: 'a' }, { url: 'b' }] }],
  ])('should add an element %s to the end of the array', async (_name, data, key, value, expectedKey, expected) => {
    const { model, events } = await createModel(data);

    model.createDataNode(user, 0, key, value);

    expect(model.serialized.blocks[0].data).toEqual(expected);
    expect((events[0] as DataNodeAddedEvent).detail.index.dataKey).toBe(expectedKey);
  });

  it('should not treat digits as a position in an object', async () => {
    const { model } = await createModel({ meta: { url: 'a' } });

    model.createDataNode(user, 0, 'meta.5', 'b');

    expect(JSON.stringify(model.serialized.blocks[0].data)).toBe('{"meta":{"5":"b","url":"a"}}');
  });

  describe('a node changed while it is being replaced', () => {
    /**
     * Replaces `meta` while a listener reacts to its removal
     * @param react - what the listener does
     */
    const replace = async (react: (model: EditorJSModel) => void): Promise<unknown[]> => {
      const { model, events } = await createModel({ meta: { url: 'a' } });
      let isDone = false;

      model.addEventListener(EventType.Changed, (event: ModelEvents) => {
        if (!isDone && event.constructor.name === 'DataNodeRemovedEvent') {
          isDone = true;
          react(model);
        }
      });
      model.insertData(remoteUser, Index.data(0, createDataKey('meta')), 'new');

      return [model.serialized.blocks[0].data, ...events.map(({ detail, constructor }) => [constructor.name, detail.data])];
    };

    it('should be reported with its current data', async () => {
      expect(await replace(model => model.updateValue(user, 0, createDataKey('meta'), 'late'))).toEqual([
        { meta: 'late' },
        ['DataNodeRemovedEvent', { url: 'a' }],
        ['ValueModifiedEvent', {
          value: 'late',
          previous: 'new',
        }],
        ['DataNodeAddedEvent', 'late'],
      ]);
    });

    it('should be reported at its current position', async () => {
      const { model, events } = await createModel({ rows: [{ cells: [text('a'), 'b'] }] });

      reactOnce(model, event => event.constructor.name === 'DataNodeRemovedEvent', () => model.createDataNode(user, 0, 'rows.0', 'new'));
      model.modifyData(user, Index.data(0, createDataKey('rows.0.cells.0')), {
        value: 'c',
        previous: null,
      });

      expect(model.serialized.blocks[0].data).toEqual({ rows: ['new', { cells: ['c', 'b'] }] });
      expect(events.map(({ detail }) => [detail.action, (detail.index as unknown as { dataKey: string }).dataKey])).toEqual([
        ['removed', 'rows.0.cells.0'],
        ['added', 'rows.0'],
        ['added', 'rows.1.cells.0'],
      ]);
    });

    it('should not be reported as added after it has been removed', async () => {
      expect(await replace(model => model.removeDataNode(user, 0, 'meta'))).toEqual([
        {},
        ['DataNodeRemovedEvent', { url: 'a' }],
        ['DataNodeRemovedEvent', 'new'],
      ]);
    });
  });

  it('should report a key once when it is filled before its initialization event', async () => {
    const { model } = await createModel();
    const keys: unknown[] = [];

    model.addEventListener(EventType.Changed, (event: ModelEvents) => {
      if (event instanceof BlockAddedEvent) {
        model.createDataNode(user, 0, 'text', text(''));
      } else {
        keys.push((event as DataNodeAddedEvent).detail.index.dataKey);
      }
    });
    model.addBlock(user, {
      name: 'paragraph',
      data: { text: undefined },
    });
    await Promise.resolve();

    expect(keys).toEqual(['text']);
  });

  it('should report initial data the way it is when its event is dispatched', async () => {
    const { model } = await createModel();
    const reported: unknown[] = [];

    model.addEventListener(EventType.Changed, (event: ModelEvents) => {
      if (event instanceof BlockAddedEvent) {
        model.updateValue(user, 0, createDataKey('style'), 'new');
        model.removeDataNode(user, 0, 'meta.url');
      } else if (event instanceof DataNodeAddedEvent) {
        reported.push(event.detail.data);
      }
    });
    model.addBlock(user, {
      name: 'list',
      data: {
        style: 'old',
        meta: {
          url: 'a',
          title: 'b',
        },
      },
    });
    await Promise.resolve();

    expect(reported).toEqual(['new', { title: 'b' }]);
  });

  it('should report nothing when initial data is inserted again before its event', async () => {
    const { model, events } = await createModel();

    reactOnce(model, event => event instanceof BlockAddedEvent, () => model.insertData(user, Index.data(0, createDataKey('items')), ['a']));
    model.addBlock(user, {
      name: 'list',
      data: { items: ['a'] },
    });

    expect(kinds(events)).toEqual(['BlockAddedEvent']);
  });

  it.each(['items.name', 'items.', 'items.-1', 'items.1e0', 'items.name.url'])('should reject the key "%s" in an array', async (key) => {
    const { model, events } = await createModel({ items: ['a'] });
    const dataKey = createDataKey(key);

    expect(() => model.createDataNode(user, 0, key, 'b')).toThrow(InvalidParentError);
    expect(() => model.insertData(user, Index.data(0, dataKey), 'b')).toThrow(InvalidParentError);
    expect(() => model.updateValue(user, 0, dataKey, 'b')).toThrow(InvalidParentError);
    expect(() => model.insertText(user, 0, dataKey, 'b')).toThrow(InvalidParentError);
    expect(events).toEqual([]);
    expect(model.serialized.blocks[0].data).toEqual({ items: ['a'] });
  });

  it.each([{}, { title: undefined }])('should not create a missing text when the position is invalid: %j', async (data) => {
    const { model, events } = await createModel(data);
    const before = model.serialized;

    expect(() => model.insertText(user, 0, createDataKey('title'), 'a', 1)).toThrow('Index 1 is not in valid range [0, 0]');
    expect(events).toEqual([]);
    expect(model.serialized).toEqual(before);
  });

  it('should change nothing when the same data is inserted again', async () => {
    const { model, events } = await createModel({
      meta: {
        url: 'a',
        caption: text('b'),
      },
    });

    model.insertData(remoteUser, Index.data(0, createDataKey('meta')), {
      url: 'a',
      caption: text('b'),
    });

    expect(events).toEqual([]);
  });

  it.each([
    ['at the top', { [bracketKey]: 'a' }],
    ['in an object', { meta: { [bracketKey]: {} } }],
    ['in an array', { rows: [{ [bracketKey]: 'a' }] }],
  ])('should keep the current document when a loaded one has a key with brackets %s', async (_name, data) => {
    const { model, events } = await createModel({ meta: 'current' });

    expect(() => model.initializeDocument({
      blocks: [{
        name: 'tool',
        data: { meta: 'new' },
      }, {
        name: 'tool',
        data: data as BlockNodeDataSerialized,
      }],
    })).toThrow('brackets');
    expect(model.serialized.blocks.map(block => block.data)).toEqual([{ meta: 'current' }]);
    expect(events).toEqual([]);
  });
});
