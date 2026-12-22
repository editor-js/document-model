import process from 'node:process';
/* eslint-disable @typescript-eslint/no-magic-numbers -- text offsets in the fixture documents */
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { EditorAPI } from '@editorjs/sdk';
import { mountDocument } from '../support/editor.js';

/**
 * Fixture window, with the editor API its tools expose
 */
interface FixtureWindow {
  /** Editor API */
  editorApi: EditorAPI;
  /** Lets the pending render of the slow header fixture tool finish */
  finishSlowRender: () => void;
}

/**
 * Text caret index as read in the page
 */
interface CaretIndex {
  /** Segments of a text index; absent for other indexes */
  segments?: CaretSegment[];
}

/**
 * Block of a fixture document
 */
interface FixtureBlock {
  /** Tool name */
  type: string;
  /** Block data; strings become text inputs */
  data: Record<string, string>;
}

/**
 * Block as read back from the model
 */
interface ModelBlock {
  /** Tool name */
  type: string;
  /** Text of each text input, in model order */
  text: Record<string, string>;
}

/**
 * Caret segment as read back from the model
 */
interface CaretSegment {
  /** Block index */
  blockIndex: number;
  /** Data key */
  dataKey: string;
  /** Text range */
  textRange: [number, number];
}

/**
 * Paragraph block
 * @param text - text of the block's only input
 */
const paragraph = (text: string): FixtureBlock => ({
  type: 'paragraph',
  data: { text },
});

/**
 * Header-like block
 * @param text - text of the block's only input
 */
const header = (text: string): FixtureBlock => ({
  type: 'testHeader',
  data: { text },
});

/**
 * Delimiter-like block, without text inputs
 */
const delimiter = (): FixtureBlock => ({
  type: 'testDelimiter',
  data: {},
});

/**
 * Mounts a document of fixture blocks
 * @param page - Playwright page
 * @param blocks - document to mount, in order
 */
async function mount(page: Page, blocks: FixtureBlock[]): Promise<void> {
  await mountDocument(page, `?doc=${encodeURIComponent(JSON.stringify(blocks))}`);
}

/**
 * Reads every block from the model through the editor API the fixture exposes
 * @param page - Playwright page
 */
async function readBlocks(page: Page): Promise<ModelBlock[]> {
  return page.evaluate(() => {
    const { editorApi } = window as unknown as FixtureWindow;
    const blocks: ModelBlock[] = [];

    for (let index = 0; index < editorApi.blocks.getBlocksCount(); index++) {
      const text: Record<string, string> = {};

      for (const key of editorApi.blocks.getTextKeys({ block: index })) {
        text[key] = editorApi.text.get({
          block: index,
          key,
        });
      }

      blocks.push({
        type: editorApi.blocks.getToolByIndex(index)!,
        text,
      });
    }

    return blocks;
  });
}

/**
 * Reads the current user's caret from the model
 * @param page - Playwright page
 */
async function readCaret(page: Page): Promise<CaretSegment[] | undefined> {
  return page.evaluate(() => {
    const { editorApi } = window as unknown as FixtureWindow;
    const index = editorApi.selection.getCaret()?.index as CaretIndex | null | undefined;

    return index?.segments?.map(({ blockIndex, dataKey, textRange }) => ({
      blockIndex,
      dataKey: String(dataKey),
      textRange,
    }));
  });
}

/**
 * Sets the DOM selection between offsets of two text inputs, after focusing the first one with a click
 * @param page - Playwright page
 * @param start - position of the textbox among all textboxes, and the text offset in it
 * @param end - same for the selection end; the start when omitted
 */
async function select(page: Page, start: [number, number], end: [number, number] = start): Promise<void> {
  await page.getByRole('textbox').nth(start[0])
    .click();
  await page.evaluate(([startPoint, endPoint]) => {
    const boxes = Array.from(document.querySelectorAll('[role="textbox"]'));

    const resolve = ([boxIndex, offset]: [number, number]): [Node, number] => {
      const box = boxes[boxIndex];
      const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
      let remaining = offset;

      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const length = node.textContent?.length ?? 0;

        if (remaining <= length) {
          return [node, remaining];
        }

        remaining -= length;
      }

      return [box, 0];
    };

    const range = document.createRange();

    range.setStart(...resolve(startPoint));
    range.setEnd(...resolve(endPoint));

    const selection = document.getSelection()!;

    selection.removeAllRanges();
    selection.addRange(range);
  }, [start, end] as const);

  /**
   * Lets the editor's selectionchange handler record the caret
   */
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
}

test.describe('merging blocks', () => {
  test('Backspace at the start of a paragraph merges it into the previous one, caret at the junction', async ({ page }) => {
    await mount(page, [paragraph('Hello'), paragraph('World')]);
    await select(page, [1, 0]);

    await page.keyboard.press('Backspace');

    await expect.poll(() => readBlocks(page)).toEqual([{
      type: 'paragraph',
      text: { text: 'HelloWorld' },
    }]);
    expect(await readCaret(page)).toEqual([{
      blockIndex: 0,
      dataKey: 'text',
      textRange: [5, 5],
    }]);

    await page.keyboard.type('!');

    await expect.poll(() => readBlocks(page)).toEqual([{
      type: 'paragraph',
      text: { text: 'Hello!World' },
    }]);
  });

  test('Backspace at the start of a header merges it into the previous paragraph in one step', async ({ page }) => {
    await mount(page, [paragraph('Hello'), header('Title')]);
    await select(page, [1, 0]);

    await page.keyboard.press('Backspace');

    await expect.poll(() => readBlocks(page)).toEqual([{
      type: 'paragraph',
      text: { text: 'HelloTitle' },
    }]);
  });

  test('Backspace and Delete with the caret anchored on the input element, after its text, act at the end of the text', async ({ page }) => {
    const collapseToEnd = (box: number): Promise<void> => page.getByRole('textbox').nth(box)
      .evaluate(element => document.getSelection()!.collapse(element, element.childNodes.length));

    await mount(page, [paragraph('Hello'), paragraph('World')]);
    await select(page, [1, 0]);
    await collapseToEnd(1);

    await page.keyboard.press('Backspace');

    await expect.poll(() => readBlocks(page)).toEqual([paragraph('Hello'), paragraph('Worl')].map(({ type, data }) => ({
      type,
      text: data,
    })));

    await collapseToEnd(0);
    await page.keyboard.press('Delete');

    await expect.poll(() => readBlocks(page)).toEqual([{
      type: 'paragraph',
      text: { text: 'HelloWorl' },
    }]);
  });

  test('Backspace in an empty paragraph removes it', async ({ page }) => {
    await mount(page, [paragraph('Hello'), paragraph('')]);
    await select(page, [1, 0]);

    await page.keyboard.press('Backspace');

    await expect.poll(() => readBlocks(page)).toEqual([{
      type: 'paragraph',
      text: { text: 'Hello' },
    }]);
  });

  test('Backspace after an empty paragraph removes it and keeps the current block\'s tool', async ({ page }) => {
    await mount(page, [paragraph(''), header('Title')]);
    await select(page, [1, 0]);

    await page.keyboard.press('Backspace');

    await expect.poll(() => readBlocks(page)).toEqual([{
      type: 'testHeader',
      text: { text: 'Title' },
    }]);
  });

  test('Delete at the end of a paragraph merges the next block', async ({ page }) => {
    await mount(page, [paragraph('Hello'), header('Title')]);
    await select(page, [0, 5]);

    await page.keyboard.press('Delete');

    await expect.poll(() => readBlocks(page)).toEqual([{
      type: 'paragraph',
      text: { text: 'HelloTitle' },
    }]);
  });

  test('deleting a cross-block selection joins the edge blocks', async ({ page }) => {
    await mount(page, [paragraph('Hello'), paragraph('Middle'), paragraph('World')]);
    await select(page, [0, 2], [2, 3]);

    await page.keyboard.press('Backspace');

    await expect.poll(() => readBlocks(page)).toEqual([{
      type: 'paragraph',
      text: { text: 'Held' },
    }]);
  });

  test('typing over a cross-block selection joins the edge blocks', async ({ page }) => {
    await mount(page, [paragraph('Hello'), paragraph('World')]);
    await select(page, [0, 2], [1, 3]);

    await page.keyboard.type('x');

    await expect.poll(() => readBlocks(page)).toEqual([{
      type: 'paragraph',
      text: { text: 'Hexld' },
    }]);
  });

  test('typing over a selected paragraph and header leaves a paragraph', async ({ page }) => {
    await mount(page, [paragraph('Hello'), header('World')]);
    await select(page, [0, 0], [1, 5]);

    await page.keyboard.type('x');

    await expect.poll(() => readBlocks(page)).toEqual([{
      type: 'paragraph',
      text: { text: 'x' },
    }]);
  });

  test('typing after a triple-click on a paragraph above a header leaves the header unchanged', async ({ page }) => {
    await mount(page, [paragraph('Hello'), header('Title')]);
    await page.getByRole('textbox', { name: 'Paragraph' }).click({ clickCount: 3 });

    await page.keyboard.type('x');

    await expect.poll(() => readBlocks(page)).toEqual([
      {
        type: 'paragraph',
        text: { text: 'x' },
      },
      {
        type: 'testHeader',
        text: { text: 'Title' },
      },
    ]);
  });

  test('Delete after a triple-click on a paragraph above a header leaves the header unchanged', async ({ page }) => {
    await mount(page, [paragraph('Hello'), header('Title')]);
    await page.getByRole('textbox', { name: 'Paragraph' }).click({ clickCount: 3 });

    await page.keyboard.press('Delete');

    await expect.poll(() => readBlocks(page)).toEqual([
      {
        type: 'paragraph',
        text: { text: '' },
      },
      {
        type: 'testHeader',
        text: { text: 'Title' },
      },
    ]);
  });

  /**
   * While text is selected the inline toolbar is open; its keyboard navigation only takes Enter
   * over once one of its items is focused, so here Enter reaches the editor
   */
  test('Enter over a cross-block selection leaves two blocks', async ({ page }) => {
    await mount(page, [paragraph('Hello'), paragraph('Middle'), paragraph('Again')]);
    await select(page, [0, 2], [2, 2]);

    await page.keyboard.press('Enter');

    await expect.poll(() => readBlocks(page)).toEqual([
      {
        type: 'paragraph',
        text: { text: 'He' },
      },
      {
        type: 'paragraph',
        text: { text: 'ain' },
      },
    ]);
  });

  test('Backspace at the start of a block\'s second input moves the caret to its first input', async ({ page }) => {
    await mount(page, [paragraph('Hello'), {
      type: 'testTwoInputs',
      data: {
        title: 'Title',
        body: 'Body',
      },
    }]);
    await select(page, [2, 0]);

    await page.keyboard.press('Backspace');
    await page.keyboard.type('!');

    await expect.poll(() => readBlocks(page)).toEqual([
      {
        type: 'paragraph',
        text: { text: 'Hello' },
      },
      {
        type: 'testTwoInputs',
        text: {
          title: 'Title!',
          body: 'Body',
        },
      },
    ]);
  });

  test('a word delete after leading spaces leaves the previous input of the block unchanged', async ({ page }) => {
    await mount(page, [{
      type: 'testTwoInputs',
      data: {
        title: 'Some title',
        body: '  foo',
      },
    }]);
    await select(page, [1, 2]);

    await page.keyboard.press(process.platform === 'darwin' ? 'Alt+Backspace' : 'Control+Backspace');

    await expect.poll(() => readBlocks(page)).toEqual([{
      type: 'testTwoInputs',
      text: {
        title: 'Some title',
        body: 'foo',
      },
    }]);
  });

  test('Backspace right after a delimiter removes it and leaves the caret in place', async ({ page }) => {
    await mount(page, [paragraph('Hello'), delimiter(), paragraph('World')]);
    await select(page, [1, 0]);

    await page.keyboard.press('Backspace');
    await page.keyboard.type('x');

    await expect.poll(() => readBlocks(page)).toEqual([
      {
        type: 'paragraph',
        text: { text: 'Hello' },
      },
      {
        type: 'paragraph',
        text: { text: 'xWorld' },
      },
    ]);
  });

  test('Delete right before a delimiter removes it and leaves the caret in place', async ({ page }) => {
    await mount(page, [paragraph('Hello'), delimiter(), paragraph('World')]);
    await select(page, [0, 5]);

    await page.keyboard.press('Delete');
    await page.keyboard.type('x');

    await expect.poll(() => readBlocks(page)).toEqual([
      {
        type: 'paragraph',
        text: { text: 'Hellox' },
      },
      {
        type: 'paragraph',
        text: { text: 'World' },
      },
    ]);
  });

  test('a programmatic merge keeps the caret in a block after the merged pair', async ({ page }) => {
    await mount(page, [paragraph('Alpha'), paragraph('Beta'), paragraph('Gamma')]);
    await select(page, [2, 2]);

    await page.evaluate(() => {
      const { editorApi } = window as unknown as FixtureWindow;

      editorApi.blocks.merge({ block: 1 });
    });
    await page.keyboard.type('x');

    await expect.poll(() => readBlocks(page)).toEqual([
      {
        type: 'paragraph',
        text: { text: 'AlphaBeta' },
      },
      {
        type: 'paragraph',
        text: { text: 'Gaxmma' },
      },
    ]);
  });

  test('Delete before a block that is still rendering merges it and keeps the block after it on the page', async ({ page }) => {
    await mount(page, [paragraph('Alpha'), paragraph('Gamma')]);
    await select(page, [0, 5]);
    await page.evaluate(() => {
      const { editorApi } = window as unknown as FixtureWindow;

      editorApi.blocks.insert({
        type: 'testSlowHeader',
        data: {
          text: {
            $t: 't',
            value: 'Slow',
            fragments: [],
          },
        },
        index: 1,
      });
    });

    await page.keyboard.press('Delete');
    await page.evaluate(() => (window as unknown as FixtureWindow).finishSlowRender());

    await expect.poll(() => readBlocks(page)).toEqual([
      {
        type: 'paragraph',
        text: { text: 'AlphaSlow' },
      },
      {
        type: 'paragraph',
        text: { text: 'Gamma' },
      },
    ]);
    await expect(page.getByRole('textbox')).toHaveText(['AlphaSlow', 'Gamma']);
  });

  test('a programmatic merge leaves the focus in a field outside the editor when the user has no caret', async ({ page }) => {
    await mount(page, [paragraph('Alpha'), paragraph('Beta')]);
    await page.evaluate(() => {
      const field = document.createElement('input');

      field.id = 'outside';
      document.body.prepend(field);
    });
    await page.locator('#outside').click();
    expect(await readCaret(page)).toBeUndefined();

    await page.evaluate(() => {
      (window as unknown as FixtureWindow).editorApi.blocks.merge({ block: 1 });
    });

    await expect(page.getByRole('textbox').filter({ hasText: 'AlphaBeta' })).toHaveCount(1);
    await expect(page.locator('#outside')).toBeFocused();
    expect(await readCaret(page)).toBeUndefined();
  });
});
