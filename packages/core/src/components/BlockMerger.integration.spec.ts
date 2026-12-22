/* eslint-disable @typescript-eslint/no-magic-numbers */
import { jest, beforeEach, describe, it, expect } from '@jest/globals';
import type { BlockNodeInit, CoreConfigValidated, DataKey, InlineFragment } from '@editorjs/sdk';
import { BlockChildType, EventType, NODE_TYPE_HIDDEN_PROP, TextIndex } from '@editorjs/sdk';
import { EditorJSModel } from '@editorjs/model';

const USER_ID = 'merge-user';
const DOCUMENT_ID = 'merge-doc';

/**
 * Conversion config of a mocked tool
 */
interface MockConversionConfig {
  /** Export key path or function */
  export?: string | ((data: Record<string, unknown>) => string);
}

/**
 * Conversion configs of the mocked tools, by tool name.
 * `undefined` means the tool has no conversion config; a missing tool is not registered.
 */
const tools: Record<string, MockConversionConfig | undefined> = {};

const exportTextContent = jest.fn((name: string, data: Record<string, unknown>): string => {
  const exportConfig = tools[name]?.export;

  if (typeof exportConfig === 'function') {
    return exportConfig(data);
  }

  throw new Error('exportTextContent should be called only for export functions in these tests');
});

jest.unstable_mockModule('../tools/ToolsManager', () => ({
  default: jest.fn(() => ({
    blockTools: {
      get: jest.fn((name: string) => {
        if (!(name in tools)) {
          return undefined;
        }

        return {
          name,
          options: tools[name] === undefined ? {} : { conversionConfig: tools[name] },
          exportTextContent: (data: Record<string, unknown>) => exportTextContent(name, data),
        };
      }),
    },
  })),
}));

const ToolsManager = (await import('../tools/ToolsManager')).default;
const { BlockMerger } = await import('./BlockMerger.js');

/**
 * Serialized text node
 * @param value - text content of the node
 * @param fragments - inline fragments
 */
const text = (value: string, fragments: InlineFragment[] = []): Record<string, unknown> => ({
  [NODE_TYPE_HIDDEN_PROP]: BlockChildType.Text,
  value,
  fragments,
});

/**
 * Bold fragment
 * @param start - start offset
 * @param end - end offset
 */
const bold = (start: number, end: number): InlineFragment => ({
  tool: 'bold',
  range: [start, end],
} as InlineFragment);

/**
 * Text range in one input, for building composite text indexes
 * @param blockIndex - block position
 * @param dataKey - key of the text input in the block data
 * @param start - start offset
 * @param end - end offset
 */
const segment = (blockIndex: number, dataKey: string, start: number, end: number): TextIndex['segments'][number] => ({
  blockIndex,
  dataKey: dataKey as DataKey,
  textRange: [start, end],
});

/**
 * Block as compared in these tests
 */
interface ComparableBlock {
  /** Block id */
  id?: string;
  /** Tool name */
  name: string;
  /** Block data */
  data: unknown;
  /** Per-plugin data, when not empty */
  plugins?: unknown;
}

describe('BlockMerger (real model, mocked tools)', () => {
  let model: EditorJSModel;
  let merger: InstanceType<typeof BlockMerger>;

  /**
   * Creates the document from block inits
   * @param blocks - blocks to add
   */
  const setup = (blocks: BlockNodeInit[]): void => {
    blocks.forEach((block, i) => model.addBlock(USER_ID, block, i));
  };

  /**
   * Serialized blocks without volatile fields
   */
  const blocks = (): ComparableBlock[] =>
    model.serialized.blocks.map(({ id, name, data, plugins }) => ({
      id,
      name,
      data,
      ...(plugins !== undefined && Object.keys(plugins).length > 0 && { plugins }),
    }));

  beforeEach(() => {
    for (const key of Object.keys(tools)) {
      delete tools[key];
    }

    tools.paragraph = { export: 'text' };
    tools.header = { export: 'text' };
    tools.delimiter = undefined;
    exportTextContent.mockClear();

    model = new EditorJSModel(USER_ID, { identifier: DOCUMENT_ID });

    // @ts-expect-error - mocked constructor
    const toolsManager = new ToolsManager();

    merger = new BlockMerger(model, toolsManager, {
      defaultBlock: 'paragraph',
      userId: USER_ID,
    } as CoreConfigValidated);
  });

  describe('appending content', () => {
    it('should append the text at the end of the previous block', () => {
      setup([
        {
          id: 'a',
          name: 'paragraph',
          data: { text: text('Hello') },
        },
        {
          id: 'b',
          name: 'paragraph',
          data: { text: text(' world') },
        },
      ]);

      merger.merge({ block: 1 });

      expect(blocks()).toEqual([{
        id: 'a',
        name: 'paragraph',
        data: { text: text('Hello world') },
      }]);
    });

    it('should re-apply the merged block\'s fragments shifted by the junction offset', () => {
      setup([
        {
          id: 'a',
          name: 'paragraph',
          data: { text: text('Hello') },
        },
        {
          id: 'b',
          name: 'paragraph',
          data: { text: text(' world', [bold(1, 6)]) },
        },
      ]);

      merger.merge({ block: 'b' as never });

      expect(blocks()[0].data).toEqual({ text: text('Hello world', [bold(6, 11)]) });
    });

    it('should not extend formatting at the end of the previous block over the appended text', () => {
      setup([
        {
          id: 'a',
          name: 'paragraph',
          data: { text: text('Hello', [bold(0, 5)]) },
        },
        {
          id: 'b',
          name: 'paragraph',
          data: { text: text(' world') },
        },
      ]);

      merger.merge({ block: 1 });

      expect(blocks()[0].data).toEqual({ text: text('Hello world', [bold(0, 5)]) });
    });

    it('should join a run that continues across the junction', () => {
      setup([
        {
          id: 'a',
          name: 'paragraph',
          data: { text: text('Hello', [bold(2, 5)]) },
        },
        {
          id: 'b',
          name: 'paragraph',
          data: { text: text('World', [bold(0, 2)]) },
        },
      ]);

      merger.merge({ block: 1 });

      expect(blocks()[0].data).toEqual({ text: text('HelloWorld', [bold(2, 7)]) });
    });
  });

  describe('{ block }', () => {
    it('should keep the previous block\'s id and return the junction', () => {
      setup([
        {
          id: 'a',
          name: 'paragraph',
          data: { text: text('Hello') },
        },
        {
          id: 'b',
          name: 'paragraph',
          data: { text: text('World') },
        },
      ]);

      const junction = merger.merge({ block: 1 });

      expect(junction).toEqual({
        block: 'a',
        key: 'text',
        offset: 5,
      });
      expect(model.length).toBe(1);
    });

    it('should convert a header merged into a paragraph, keeping formatting', () => {
      setup([
        {
          id: 'a',
          name: 'paragraph',
          data: { text: text('Hello ') },
        },
        {
          id: 'b',
          name: 'header',
          data: {
            text: text('World', [bold(0, 5)]),
            level: 2,
          },
        },
      ]);

      merger.merge({ block: 1 });

      expect(blocks()).toEqual([{
        id: 'a',
        name: 'paragraph',
        data: { text: text('Hello World', [bold(6, 11)]) },
      }]);
    });

    it('should convert a paragraph merged into a header', () => {
      setup([
        {
          id: 'a',
          name: 'header',
          data: {
            text: text('Title'),
            level: 2,
          },
        },
        {
          id: 'b',
          name: 'paragraph',
          data: { text: text(' end') },
        },
      ]);

      merger.merge({ block: 1 });

      expect(blocks()).toEqual([{
        id: 'a',
        name: 'header',
        data: {
          text: text('Title end'),
          level: 2,
        },
      }]);
    });

    it('should append into the last text input of the previous block', () => {
      setup([
        {
          id: 'a',
          name: 'paragraph',
          data: {
            title: text('T'),
            text: text('Body'),
          },
        },
        {
          id: 'b',
          name: 'paragraph',
          data: { text: text('!') },
        },
      ]);

      const junction = merger.merge({ block: 1 });

      expect(junction).toEqual({
        block: 'a',
        key: 'text',
        offset: 4,
      });
      expect(blocks()[0].data).toEqual({
        title: text('T'),
        text: text('Body!'),
      });
    });
  });

  describe('absorbed content', () => {
    it('should absorb a nested export key path with its fragments', () => {
      tools.list = { export: 'items.1.text' };
      setup([
        {
          id: 'a',
          name: 'paragraph',
          data: { text: text('A') },
        },
        {
          id: 'b',
          name: 'list',
          data: { items: [{ text: text('x') }, { text: text('yz', [bold(0, 1)]) }] },
        },
      ]);

      merger.merge({ block: 1 });

      expect(blocks()).toEqual([{
        id: 'a',
        name: 'paragraph',
        data: { text: text('Ayz', [bold(1, 2)]) },
      }]);
    });

    it('should absorb an export function\'s string without fragments', () => {
      tools.quote = { export: (data: Record<string, unknown>): string => `${String((data.text as Record<string, unknown>).value)}!` };
      setup([
        {
          id: 'a',
          name: 'paragraph',
          data: { text: text('A') },
        },
        {
          id: 'b',
          name: 'quote',
          data: { text: text('q', [bold(0, 1)]) },
        },
      ]);

      merger.merge({ block: 1 });

      expect(blocks()[0].data).toEqual({ text: text('Aq!') });
    });

    it('should absorb the first text input when the tool has no conversion config, without exportTextContent', () => {
      tools.note = undefined;
      setup([
        {
          id: 'a',
          name: 'paragraph',
          data: { text: text('A') },
        },
        {
          id: 'b',
          name: 'note',
          data: {
            first: text('1', [bold(0, 1)]),
            second: text('2'),
          },
        },
      ]);

      merger.merge({ block: 1 });

      expect(blocks()).toEqual([{
        id: 'a',
        name: 'paragraph',
        data: { text: text('A1', [bold(1, 2)]) },
      }]);
      expect(exportTextContent).not.toHaveBeenCalled();
    });

    it('should drop an input the export does not cover', () => {
      tools.quote = { export: 'text' };
      setup([
        {
          id: 'a',
          name: 'paragraph',
          data: { text: text('A') },
        },
        {
          id: 'b',
          name: 'quote',
          data: {
            text: text('q'),
            caption: text('c'),
          },
        },
      ]);

      merger.merge({ block: 1 });

      expect(blocks()).toEqual([{
        id: 'a',
        name: 'paragraph',
        data: { text: text('Aq') },
      }]);
    });

    it('should absorb nothing for an export key path that is not a text input, and still remove the block', () => {
      tools.odd = { export: 'missing' };
      setup([
        {
          id: 'a',
          name: 'paragraph',
          data: { text: text('A') },
        },
        {
          id: 'b',
          name: 'odd',
          data: { text: text('q') },
        },
      ]);

      merger.merge({ block: 1 });

      expect(blocks()).toEqual([{
        id: 'a',
        name: 'paragraph',
        data: { text: text('A') },
      }]);
    });
  });

  describe('empty blocks', () => {
    it('should remove an empty previous block and keep the merged block with its id, tool and plugin data', () => {
      setup([
        {
          id: 'a',
          name: 'paragraph',
          data: { text: text('') },
          plugins: { anchors: { id: 'one' } },
        },
        {
          id: 'b',
          name: 'header',
          data: {
            text: text('Title'),
            level: 1,
          },
          plugins: { anchors: { id: 'two' } },
        },
      ]);

      const junction = merger.merge({ block: 1 });

      expect(junction).toEqual({
        block: 'b',
        key: 'text',
        offset: 0,
      });
      expect(blocks()).toEqual([
        {
          id: 'b',
          name: 'header',
          data: {
            text: text('Title'),
            level: 1,
          },
          plugins: { anchors: { id: 'two' } },
        },
      ]);
    });

    it('should remove an empty merged block, leaving the previous block and its plugin data unchanged', () => {
      setup([
        {
          id: 'a',
          name: 'paragraph',
          data: { text: text('Hi', [bold(0, 2)]) },
          plugins: { anchors: { id: 'one' } },
        },
        {
          id: 'b',
          name: 'paragraph',
          data: { text: text('') },
          plugins: { anchors: { id: 'two' } },
        },
      ]);

      const junction = merger.merge({ block: 1 });

      expect(junction).toEqual({
        block: 'a',
        key: 'text',
        offset: 2,
      });
      expect(blocks()).toEqual([
        {
          id: 'a',
          name: 'paragraph',
          data: { text: text('Hi', [bold(0, 2)]) },
          plugins: { anchors: { id: 'one' } },
        },
      ]);
    });
  });

  describe('{ block } validation', () => {
    const doc: BlockNodeInit[] = [
      {
        id: 'a',
        name: 'paragraph',
        data: { text: text('A') },
      },
      {
        id: 'd',
        name: 'delimiter',
        data: {},
      },
      {
        id: 'b',
        name: 'paragraph',
        data: { text: text('B') },
      },
      {
        id: 'u',
        name: 'unknown',
        data: { text: text('U') },
      },
    ];

    it.each([
      ['an unknown id', 'nope', /nope/],
      ['an index past the end', 9, 'Block 9 does not exist'],
      ['an index equal to the block count', 4, 'Block 4 does not exist'],
      ['a negative index', -1, 'Block -1 does not exist'],
      ['the first block', 0, 'Cannot merge the first block: there is no block before it'],
      ['a block without text inputs', 1, 'Cannot merge: the block has no text inputs'],
      ['a block after one without text inputs', 2, 'Cannot merge: the previous block has no text inputs'],
      ['a block whose tool is not registered', 3, 'Cannot merge: tool "unknown" of the end block is not registered'],
    ])('should throw for %s, leaving the document unchanged', (_, block, message) => {
      setup(doc);

      const before = model.serialized;

      expect(() => merger.merge({ block: block as never })).toThrow(message);
      expect(model.serialized).toEqual(before);
    });
  });

  describe('events', () => {
    it('should dispatch every event before returning', async () => {
      setup([
        {
          id: 'a',
          name: 'paragraph',
          data: { text: text('Hello', [bold(0, 5)]) },
        },
        {
          id: 'b',
          name: 'paragraph',
          data: { text: text('World', [bold(0, 2)]) },
        },
      ]);

      await Promise.resolve();

      const events: string[] = [];

      model.addEventListener(EventType.Changed, (event: Event) => events.push(event.constructor.name));

      merger.merge({ block: 1 });

      const synchronous = [...events];

      await new Promise(resolve => setTimeout(resolve, 0));

      expect(synchronous.length).toBeGreaterThan(0);
      expect(events).toEqual(synchronous);
    });
  });

  describe('events of empty parts', () => {
    /**
     * Records the names of the model events dispatched while running a callback
     * @param run - callback to record events of
     */
    const recordEvents = (run: () => void): string[] => {
      const events: string[] = [];
      const listener = (event: Event): number => events.push(event.constructor.name);

      model.addEventListener(EventType.Changed, listener);
      run();
      model.removeEventListener(EventType.Changed, listener);

      return events;
    };

    it('should not dispatch text events when there is no text to remove or append', () => {
      setup([
        {
          id: 'a',
          name: 'paragraph',
          data: { text: text('Hello') },
        },
        {
          id: 'b',
          name: 'paragraph',
          data: { text: text('') },
        },
      ]);

      expect(recordEvents(() => merger.merge({ block: 1 }))).toEqual(['BlockRemovedEvent']);
    });

    it('should not dispatch text removal events for the empty edges of a boundary range', () => {
      setup([
        {
          id: 'a',
          name: 'paragraph',
          data: { text: text('Hello') },
        },
        {
          id: 'b',
          name: 'paragraph',
          data: { text: text('World') },
        },
      ]);

      const events = recordEvents(() => merger.merge({
        index: new TextIndex([segment(0, 'text', 5, 5), segment(1, 'text', 0, 0)]),
      }));

      expect(events).not.toContain('TextRemovedEvent');
    });
  });

  describe('first block with several inputs', () => {
    it('should keep a first block with an empty and a non-empty input', () => {
      setup([
        {
          id: 'a',
          name: 'paragraph',
          data: {
            title: text('Title'),
            text: text(''),
          },
        },
        {
          id: 'b',
          name: 'paragraph',
          data: { text: text('End') },
        },
      ]);

      const junction = merger.merge({ block: 1 });

      expect(junction).toEqual({
        block: 'a',
        key: 'text',
        offset: 0,
      });
      expect(blocks()).toEqual([{
        id: 'a',
        name: 'paragraph',
        data: {
          title: text('Title'),
          text: text('End'),
        },
      }]);
    });
  });

  describe('{ index }', () => {
    it('should remove the range, merge the rest of the end block at the range start and return the junction', () => {
      setup([
        {
          id: 'a',
          name: 'paragraph',
          data: { text: text('Hello') },
        },
        {
          id: 'b',
          name: 'header',
          data: {
            text: text('World'),
            level: 1,
          },
        },
      ]);

      const junction = merger.merge({
        index: new TextIndex([segment(0, 'text', 2, 5), segment(1, 'text', 0, 2)]),
      });

      expect(junction).toEqual({
        block: 'a',
        key: 'text',
        offset: 2,
      });
      expect(blocks()).toEqual([{
        id: 'a',
        name: 'paragraph',
        data: { text: text('Herld') },
      }]);
    });

    it('should remove exactly the blocks between, including ones without text inputs, and keep the blocks after', () => {
      setup([
        {
          id: 'a',
          name: 'paragraph',
          data: { text: text('Aa') },
        },
        {
          id: 'x',
          name: 'paragraph',
          data: { text: text('X') },
        },
        {
          id: 'd',
          name: 'delimiter',
          data: {},
        },
        {
          id: 'y',
          name: 'paragraph',
          data: { text: text('Y') },
        },
        {
          id: 'b',
          name: 'paragraph',
          data: { text: text('Bb', [bold(1, 2)]) },
        },
        {
          id: 'c',
          name: 'paragraph',
          data: { text: text('C') },
        },
        {
          id: 'e',
          name: 'paragraph',
          data: { text: text('E') },
        },
      ]);

      merger.merge({
        index: new TextIndex([
          segment(0, 'text', 1, 2),
          segment(1, 'text', 0, 1),
          segment(3, 'text', 0, 1),
          segment(4, 'text', 0, 1),
        ]),
      });

      expect(blocks()).toEqual([
        {
          id: 'a',
          name: 'paragraph',
          data: { text: text('Ab', [bold(1, 2)]) },
        },
        {
          id: 'c',
          name: 'paragraph',
          data: { text: text('C') },
        },
        {
          id: 'e',
          name: 'paragraph',
          data: { text: text('E') },
        },
      ]);
    });

    it('should keep a non-empty first block with its tool when the range starts at its offset 0', () => {
      setup([
        {
          id: 'a',
          name: 'paragraph',
          data: { text: text('Hello') },
        },
        {
          id: 'b',
          name: 'header',
          data: {
            text: text('World'),
            level: 1,
          },
        },
      ]);

      merger.merge({ index: new TextIndex([segment(0, 'text', 0, 5), segment(1, 'text', 0, 2)]) });

      expect(blocks()).toEqual([{
        id: 'a',
        name: 'paragraph',
        data: { text: text('rld') },
      }]);
    });

    it('should keep the first block when the range covers all the text of both blocks', () => {
      setup([
        {
          id: 'a',
          name: 'paragraph',
          data: { text: text('Hello') },
        },
        {
          id: 'b',
          name: 'header',
          data: {
            text: text('World'),
            level: 1,
          },
        },
      ]);

      const junction = merger.merge({
        index: new TextIndex([segment(0, 'text', 0, 5), segment(1, 'text', 0, 5)]),
      });

      expect(junction).toEqual({
        block: 'a',
        key: 'text',
        offset: 0,
      });
      expect(blocks()).toEqual([{
        id: 'a',
        name: 'paragraph',
        data: { text: text('') },
      }]);
    });

    it('should remove an empty first block and keep the trimmed end block with its tool', () => {
      setup([
        {
          id: 'a',
          name: 'paragraph',
          data: { text: text('') },
        },
        {
          id: 'b',
          name: 'header',
          data: {
            text: text('World'),
            level: 1,
          },
        },
      ]);

      const junction = merger.merge({
        index: new TextIndex([segment(0, 'text', 0, 0), segment(1, 'text', 0, 2)]),
      });

      expect(junction).toEqual({
        block: 'b',
        key: 'text',
        offset: 0,
      });
      expect(blocks()).toEqual([{
        id: 'b',
        name: 'header',
        data: {
          text: text('rld'),
          level: 1,
        },
      }]);
    });

    it('should absorb only what the export carries when the range ends in another input of the end block', () => {
      tools.quote = { export: 'text' };
      setup([
        {
          id: 'a',
          name: 'paragraph',
          data: { text: text('Hello') },
        },
        {
          id: 'b',
          name: 'quote',
          data: {
            text: text('Quote'),
            caption: text('Caption'),
          },
        },
      ]);

      merger.merge({
        index: new TextIndex([segment(0, 'text', 5, 5), segment(1, 'text', 0, 5), segment(1, 'caption', 0, 3)]),
      });

      expect(blocks()).toEqual([{
        id: 'a',
        name: 'paragraph',
        data: { text: text('Hello') },
      }]);
    });

    it('should empty other inputs of the edge blocks listed in the range', () => {
      setup([
        {
          id: 'a',
          name: 'paragraph',
          data: {
            title: text('Title'),
            text: text('Body'),
          },
        },
        {
          id: 'b',
          name: 'paragraph',
          data: { text: text('End') },
        },
      ]);

      merger.merge({
        index: new TextIndex([segment(0, 'title', 2, 5), segment(0, 'text', 0, 4), segment(1, 'text', 0, 1)]),
      });

      expect(blocks()).toEqual([{
        id: 'a',
        name: 'paragraph',
        data: {
          title: text('Tind'),
          text: text(''),
        },
      }]);
    });

    describe('validation', () => {
      const doc: BlockNodeInit[] = [
        {
          id: 'a',
          name: 'paragraph',
          data: { text: text('Hello') },
        },
        {
          id: 'm',
          name: 'paragraph',
          data: { text: text('Mid') },
        },
        {
          id: 'b',
          name: 'paragraph',
          data: { text: text('World') },
        },
      ];

      it.each([
        ['a non-text index', { blockIndex: 0 }, 'Cannot merge: the index is not a text index'],
        ['a range within a single block', new TextIndex([segment(0, 'text', 0, 1)]), 'Cannot merge: the index starts and ends in the same block'],
        ['a block past the end', new TextIndex([segment(0, 'text', 0, 5), segment(7, 'text', 0, 1)]), 'Cannot merge: block 7 does not exist'],
        ['a block equal to the block count', new TextIndex([segment(0, 'text', 0, 5), segment(3, 'text', 0, 1)]), 'Cannot merge: block 3 does not exist'],
        ['a negative block', new TextIndex([segment(-1, 'text', 0, 1), segment(2, 'text', 0, 1)]), 'Cannot merge: block -1 does not exist'],
        ['a key that is not a text input, in the first segment', new TextIndex([segment(0, 'nope', 0, 0), segment(2, 'text', 0, 1)]), 'Cannot merge: "nope" is not a text input of block 0'],
        ['a key that is not a text input, in the last segment', new TextIndex([segment(0, 'text', 0, 5), segment(2, 'nope', 0, 1)]), 'Cannot merge: "nope" is not a text input of block 2'],
        ['a key that is not a text input, in a middle segment', new TextIndex([segment(0, 'text', 0, 5), segment(1, 'nope', 0, 1), segment(2, 'text', 0, 1)]), 'Cannot merge: "nope" is not a text input of block 1'],
        ['the same input named twice', new TextIndex([segment(0, 'text', 0, 5), segment(1, 'text', 0, 3), segment(1, 'text', 0, 3), segment(2, 'text', 0, 1)]), 'Cannot merge: input "text" of block 1 appears twice in the index'],
        ['a range past the end of an input', new TextIndex([segment(0, 'text', 0, 9), segment(2, 'text', 0, 1)]), 'Cannot merge: range [0, 9] is outside input "text" with length 5'],
        ['a range ending before it starts', new TextIndex([segment(0, 'text', 3, 2), segment(2, 'text', 0, 1)]), 'Cannot merge: range [3, 2] is outside input "text" with length 5'],
        ['a negative range start', new TextIndex([segment(0, 'text', -1, 5), segment(2, 'text', 0, 1)]), 'Cannot merge: range [-1, 5] is outside input "text" with length 5'],
        ['segments not ordered by block', new TextIndex([segment(2, 'text', 0, 1), segment(0, 'text', 0, 5)]), 'Cannot merge: the index segments are not ordered by block'],
      ])('should throw for %s, leaving the document unchanged', (_, index, message) => {
        setup(doc);

        const before = model.serialized;

        expect(() => merger.merge({ index: index as TextIndex })).toThrow(message);
        expect(model.serialized).toEqual(before);
      });

      it('should accept a range ending exactly at the end of an input', () => {
        setup(doc);

        expect(() => merger.merge({ index: new TextIndex([segment(0, 'text', 0, 5), segment(2, 'text', 0, 5)]) })).not.toThrow();
      });
    });

    it.each([
      ['a non-empty', 'Hello'],
      ['an empty', ''],
    ])('should give the same document as { block } over the empty boundary range, for %s previous block', (_, previous) => {
      const doc: BlockNodeInit[] = [
        {
          id: 'a',
          name: 'paragraph',
          data: { text: text(previous) },
        },
        {
          id: 'b',
          name: 'header',
          data: {
            text: text('World'),
            level: 1,
          },
        },
      ];

      setup(doc);
      merger.merge({ block: 1 });

      const viaBlock = blocks();

      model = new EditorJSModel(USER_ID, { identifier: DOCUMENT_ID });
      // @ts-expect-error - mocked constructor
      merger = new BlockMerger(model, new ToolsManager(), {
        defaultBlock: 'paragraph',
        userId: USER_ID,
      } as CoreConfigValidated);
      setup(doc);
      merger.merge({
        index: new TextIndex([segment(0, 'text', previous.length, previous.length), segment(1, 'text', 0, 0)]),
      });

      expect(blocks()).toEqual(viaBlock);
    });
  });

  describe('.removeRange()', () => {
    /**
     * Ids and text values of the document's blocks
     */
    const texts = (): unknown[] => model.serialized.blocks.map(({ id }) => [
      id,
      Object.fromEntries(Object.entries(model.getBlockTextContent(id as never)).map(([key, node]) => [key, node.value])),
    ]);

    /**
     * Segments of the user's caret
     */
    const caretSegments = (): unknown => (model.getCaret(USER_ID)?.index as TextIndex | null)?.segments;

    beforeEach(() => {
      setup([
        {
          id: 'a',
          name: 'paragraph',
          data: {
            title: text('Title'),
            text: text('Hello', [bold(0, 5)]),
            note: text('Note'),
          },
        },
        {
          id: 'd',
          name: 'delimiter',
          data: {},
        },
        {
          id: 'm',
          name: 'paragraph',
          data: { text: text('Mid') },
        },
        {
          id: 'b',
          name: 'header',
          data: {
            text: text('World'),
            caption: text('Caption'),
          },
        },
        {
          id: 'z',
          name: 'paragraph',
          data: { text: text('After') },
        },
      ]);
    });

    it('should remove the range and the blocks between, leaving the edge blocks apart with their tools', () => {
      merger.removeRange(new TextIndex([
        segment(0, 'text', 2, 5),
        segment(0, 'note', 0, 4),
        segment(2, 'text', 0, 3),
        segment(3, 'text', 0, 5),
        segment(3, 'caption', 0, 3),
      ]));

      expect(blocks()).toEqual([
        {
          id: 'a',
          name: 'paragraph',
          data: {
            title: text('Title'),
            text: text('He', [bold(0, 2)]),
            note: text(''),
          },
        },
        {
          id: 'b',
          name: 'header',
          data: {
            text: text(''),
            caption: text('tion'),
          },
        },
        {
          id: 'z',
          name: 'paragraph',
          data: { text: text('After') },
        },
      ]);
    });

    it('should keep edge blocks that end up empty', () => {
      merger.removeRange(new TextIndex([segment(2, 'text', 0, 3), segment(3, 'text', 0, 5), segment(3, 'caption', 0, 7)]));

      expect(texts().slice(2, 4)).toEqual([
        ['m', { text: '' }],
        ['b', {
          text: '',
          caption: '',
        }],
      ]);
    });

    it('should keep a start block that was already empty', () => {
      model.removeText(USER_ID, 2, 'text' as DataKey, 0, 3);

      merger.removeRange(new TextIndex([segment(2, 'text', 0, 0), segment(3, 'text', 0, 2)]));

      expect(texts().slice(2, 4)).toEqual([
        ['m', { text: '' }],
        ['b', {
          text: 'rld',
          caption: 'Caption',
        }],
      ]);
    });

    it('should not need the end block\'s tool to be registered', () => {
      delete tools.header;

      merger.removeRange(new TextIndex([segment(2, 'text', 1, 3), segment(3, 'text', 0, 2)]));

      expect(texts().slice(2, 4)).toEqual([
        ['m', { text: 'M' }],
        ['b', {
          text: 'rld',
          caption: 'Caption',
        }],
      ]);
    });

    it('should remove exactly the range within one input', () => {
      merger.removeRange(new TextIndex([segment(0, 'text', 1, 3)]));

      expect(texts()[0]).toEqual(['a', {
        title: 'Title',
        text: 'Hlo',
        note: 'Note',
      }]);
      expect(model.length).toBe(5);
    });

    it('should remove a range across several inputs of one block, keeping the block', () => {
      merger.removeRange(new TextIndex([segment(0, 'title', 2, 5), segment(0, 'text', 0, 5), segment(0, 'note', 0, 1)]));

      expect(texts()[0]).toEqual(['a', {
        title: 'Ti',
        text: '',
        note: 'ote',
      }]);
      expect(model.length).toBe(5);
    });

    it('should treat the range as continuous, whatever part of an input inside it the segments name', () => {
      merger.removeRange(new TextIndex([
        segment(0, 'title', 2, 3),
        segment(0, 'text', 1, 2),
        segment(3, 'text', 1, 2),
        segment(3, 'caption', 1, 3),
      ]));

      expect(texts().slice(0, 2)).toEqual([
        ['a', {
          title: 'Ti',
          text: '',
          note: 'Note',
        }],
        ['b', {
          text: '',
          caption: 'tion',
        }],
      ]);
    });

    it('should attribute every event to the given user and dispatch it before returning', () => {
      const users: unknown[] = [];

      model.addEventListener(EventType.Changed, event => users.push(event.detail.userId));

      merger.removeRange(new TextIndex([segment(2, 'text', 1, 3), segment(3, 'text', 0, 2)]), 'other');

      expect(users).toEqual(['other', 'other']);
    });

    it.each([
      ['a non-text index', { blockIndex: 0 }, 'Cannot remove the range: the index is not a text index'],
      ['a missing block', new TextIndex([segment(0, 'text', 0, 5), segment(7, 'text', 0, 1)]), 'Cannot remove the range: block 7 does not exist'],
      ['a key that is not a text input', new TextIndex([segment(0, 'text', 0, 5), segment(3, 'nope', 0, 1)]), 'Cannot remove the range: "nope" is not a text input of block 3'],
      ['the same input named twice', new TextIndex([segment(0, 'text', 0, 5), segment(0, 'text', 0, 5)]), 'Cannot remove the range: input "text" of block 0 appears twice in the index'],
      ['a range outside its input', new TextIndex([segment(0, 'text', 0, 5), segment(3, 'text', 0, 9)]), 'Cannot remove the range: range [0, 9] is outside input "text" with length 5'],
      ['segments not ordered by block', new TextIndex([segment(3, 'text', 0, 1), segment(0, 'text', 0, 5)]), 'Cannot remove the range: the index segments are not ordered by block'],
    ])('should throw for %s, leaving the document unchanged', (_, index, message) => {
      const before = model.serialized;

      expect(() => merger.removeRange(index as TextIndex)).toThrow(message);
      expect(model.serialized).toEqual(before);
    });

    describe('caret', () => {
      /**
       * Range from "He|llo" in block 0 to "Wo|rld" in block 3
       */
      const range = new TextIndex([
        segment(0, 'text', 2, 5),
        segment(0, 'note', 0, 4),
        segment(2, 'text', 0, 3),
        segment(3, 'text', 0, 2),
      ]);

      it.each([
        ['keep a caret in an untouched block, re-resolving its index', [segment(4, 'text', 1, 1)], [segment(2, 'text', 1, 1)]],
        ['keep a caret in an input of the start block outside the range', [segment(0, 'title', 1, 1)], [segment(0, 'title', 1, 1)]],
        ['keep a caret in an input of the end block outside the range', [segment(3, 'caption', 4, 4)], [segment(1, 'caption', 4, 4)]],
        ['keep a caret exactly at the range start', [segment(0, 'text', 2, 2)], [segment(0, 'text', 2, 2)]],
        ['keep a caret at the start of the end block', [segment(3, 'text', 0, 0)], [segment(1, 'text', 0, 0)]],
        ['shift a caret after the range end back by the removed length', [segment(3, 'text', 3, 5)], [segment(1, 'text', 1, 3)]],
        ['shift a caret exactly at the range end', [segment(3, 'text', 2, 2)], [segment(1, 'text', 0, 0)]],
        ['move a caret in removed text to the range start', [segment(0, 'text', 4, 4)], [segment(0, 'text', 2, 2)]],
        ['move a caret in removed text of the end block to the range start', [segment(3, 'text', 1, 1)], [segment(0, 'text', 2, 2)]],
        ['move a caret in a removed block to the range start', [segment(2, 'text', 1, 1)], [segment(0, 'text', 2, 2)]],
        ['collapse a selection reaching into the removed text', [segment(0, 'text', 1, 3)], [segment(0, 'text', 2, 2)]],
        ['collapse a selection equal to the range', range.segments, [segment(0, 'text', 2, 2)]],
      ])('should %s', (_, before, after) => {
        model.createCaret(USER_ID, new TextIndex([...before]));

        merger.removeRange(range);

        expect(caretSegments()).toEqual(after);
      });

      it('should keep a selection around an empty part of the range', () => {
        model.createCaret(USER_ID, new TextIndex([segment(2, 'text', 1, 3)]));

        merger.removeRange(new TextIndex([segment(2, 'text', 2, 2)]));

        expect(caretSegments()).toEqual([segment(2, 'text', 1, 3)]);
      });

      it('should shift a caret after a range within the same input', () => {
        model.createCaret(USER_ID, new TextIndex([segment(0, 'text', 4, 4)]));

        merger.removeRange(new TextIndex([segment(0, 'text', 1, 3)]));

        expect(caretSegments()).toEqual([segment(0, 'text', 2, 2)]);
      });

      it('should leave a user without a caret without one', () => {
        merger.removeRange(range);

        expect(model.getCaret(USER_ID)).toBeUndefined();
      });
    });
  });
});
