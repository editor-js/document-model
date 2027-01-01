/* @jest-environment jsdom */
import { describe, expect, it } from '@jest/globals';
import { type BlockAddedCoreEvent, CoreEventType, type EditorAPI, type EditorjsPlugin, type EditorjsPluginParams, PluginType, type TextNodeSerialized } from '@editorjs/sdk';
import Core from '@editorjs/core';
import { DOMAdapters } from '@editorjs/dom-adapters';
import { Paragraph } from '@editorjs/paragraph';

/**
 * Lets the model dispatch initialization events, and the tools render
 */
async function rendered(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0));
}

/**
 * Creates an empty editor with the real Core, and collects rendered blocks
 */
async function createEditor(): Promise<{
  /** API given to plugins */
  api: EditorAPI;
  /** Elements of rendered blocks, the newest is the last */
  blocks: HTMLElement[];
}> {
  const blocks: HTMLElement[] = [];
  let api: EditorAPI | undefined;

  /**
   * Gives the test access to the API, as it is given to plugins
   */
  class Spy implements EditorjsPlugin {
    public static readonly type = PluginType.Plugin;
    public static readonly name = 'spy';

    /**
     * @param params - plugin parameters
     */
    constructor(params: EditorjsPluginParams) {
      api = params.api;
      params.eventBus.addEventListener(`core:${CoreEventType.BlockAdded}`, (event: BlockAddedCoreEvent<HTMLElement>) => {
        blocks.push(event.detail.ui);
      });
    }

    /**
     * Nothing to release
     */
    public destroy(): void {}
  }

  const core = new Core({
    holder: document.createElement('div'),
    userId: 'user',
    defaultBlock: 'paragraph',
    data: { blocks: [] },
  });

  core
    .use(DOMAdapters)
    .use(Paragraph)
    .use(Spy);
  await core.initialize();
  await rendered();
  blocks.length = 0;

  return {
    api: api!,
    blocks,
  };
}

/**
 * Counts inputs in the block which was rendered last
 * @param blocks - rendered blocks
 */
function countInputs(blocks: HTMLElement[]): number {
  return blocks[blocks.length - 1].querySelectorAll('[role="textbox"]').length;
}

describe('Inputs of a new block with the real Core', () => {
  it.each([
    ['no text', {}],
    ['undefined text', { text: undefined }],
    ['text', {
      text: {
        $t: 't',
        value: 'a',
        fragments: [],
      } as unknown as TextNodeSerialized,
    }],
  ])('should render one input for a paragraph with %s, also after undo and redo', async (_name, data) => {
    const { api, blocks } = await createEditor();
    const count = api.document.data.blocks.length;

    api.blocks.insert({
      type: 'paragraph',
      data,
    });
    await rendered();

    expect(countInputs(blocks)).toBe(1);

    api.document.undo();

    expect(api.document.data.blocks).toHaveLength(count);

    api.document.redo();
    await rendered();

    expect(api.document.data.blocks).toHaveLength(count + 1);
    expect(blocks).toHaveLength(2);
    expect(countInputs(blocks)).toBe(1);
  });
});
