import process from 'node:process';
import { test, expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import type { EditorAPI } from '@editorjs/sdk';
import type { ForwardedKeydown } from '../fixtures/tools.js';
import { mountDocument } from '../support/editor.js';

/**
 * Block of a fixture document
 */
interface FixtureBlock {
  /** Tool name */
  type: string;
  /** Block data */
  data: Record<string, string>;
}

/**
 * Where the browser sent a native keydown, as seen by the listener of the blocks holder
 */
interface NativeKeydown {
  /** Value of `KeyboardEvent.key` */
  key: string;
  /** Whether the event's target is the blocks holder itself */
  isHolderTarget: boolean;
  /** Tag name of the event's target */
  targetTag: string;
}

/**
 * Fixture window, with what the tests record in it
 */
interface FixtureWindow {
  /** Keydowns the blocks holder received */
  nativeKeydowns: NativeKeydown[];
  /** Keydowns the fixture tool received */
  forwardedKeydowns?: ForwardedKeydown[];
  /** Keys the fixture tool cancels */
  claimedKeys: string[];
  /** Editor API */
  editorApi: EditorAPI;
  /** How many times the shortcut registered by a test ran */
  shortcutCalls: number;
}

/**
 * Upper bound on Tab presses when reaching the button, so an unreachable one fails fast
 */
const MAX_TAB_PRESSES = 5;

/**
 * Mounts a document of fixture blocks
 * @param page - Playwright page
 * @param blocks - document to mount, in order
 */
async function mount(page: Page, blocks: FixtureBlock[]): Promise<void> {
  await mountDocument(page, `?doc=${encodeURIComponent(JSON.stringify(blocks))}`);
}

/**
 * Records every keydown the blocks holder receives; read them with {@link readNativeKeydowns}
 * @param page - Playwright page
 */
async function recordNativeKeydowns(page: Page): Promise<void> {
  await page.locator('.ejs-blocks').evaluate((holder: HTMLElement) => {
    const keydowns: NativeKeydown[] = [];

    Object.assign(window, { nativeKeydowns: keydowns });
    holder.addEventListener('keydown', (event) => {
      keydowns.push({
        key: event.key,
        isHolderTarget: event.target === event.currentTarget,
        targetTag: (event.target as Element).tagName,
      });
    });
  });
}

/**
 * Returns the keydowns recorded for a key
 * @param page - Playwright page
 * @param key - value of `KeyboardEvent.key`
 */
async function readNativeKeydowns(page: Page, key: string): Promise<NativeKeydown[]> {
  return page.evaluate(
    wanted => (window as unknown as FixtureWindow).nativeKeydowns.filter(keydown => keydown.key === wanted),
    key
  );
}

/**
 * Moves focus to an element with the keyboard. A click would leave focus on the blocks holder
 * @param page - Playwright page
 * @param element - element to focus
 */
async function tabTo(page: Page, element: Locator): Promise<void> {
  /**
   * Safari on macOS moves to buttons only with Option+Tab
   */
  const browserName = page.context()
    .browser()
    ?.browserType()
    .name();
  const isSafari = browserName === 'webkit' && process.platform === 'darwin';

  for (
    let presses = 0;
    presses < MAX_TAB_PRESSES && !(await element.evaluate(el => el === document.activeElement));
    presses++
  ) {
    await page.keyboard.press(isSafari ? 'Alt+Tab' : 'Tab');
  }

  await expect(element).toBeFocused();
}

/**
 * Block of the tool that listens to `editorjs:keydown`
 * @param text - text of the block's only input
 */
const keydownTool = (text: string): FixtureBlock => ({
  type: 'testKeydown',
  data: { text },
});

/**
 * Paragraph block
 * @param text - text of the block's only input
 */
const paragraph = (text: string): FixtureBlock => ({
  type: 'paragraph',
  data: { text },
});

/**
 * Makes the fixture tool cancel `editorjs:keydown` for the passed keys
 * @param page - Playwright page
 * @param keys - values of `KeyboardEvent.key`
 */
async function claimKeys(page: Page, keys: string[]): Promise<void> {
  await page.evaluate((claimedKeys) => {
    Object.assign(window, { claimedKeys });
  }, keys);
}

/**
 * Returns the keydowns the fixture tool received for a key
 * @param page - Playwright page
 * @param key - value of `KeyboardEvent.key`
 */
async function readForwardedKeydowns(page: Page, key: string): Promise<ForwardedKeydown[]> {
  return page.evaluate(
    wanted => ((window as unknown as FixtureWindow).forwardedKeydowns ?? []).filter(keydown => keydown.key === wanted),
    key
  );
}

/**
 * Waits until the page has painted, so that the editor has handled what came before
 * @param page - Playwright page
 */
async function nextFrame(page: Page): Promise<void> {
  await page.evaluate(() => new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  }));
}

/**
 * Focuses the editor with a click and puts the caret at a text offset
 * @param page - Playwright page
 * @param box - position of the textbox among all textboxes; every fixture block here has one
 * @param offset - text offset
 */
async function placeCaret(page: Page, box: number, offset: number): Promise<void> {
  const textbox = page.getByRole('textbox').nth(box);

  await textbox.click();
  await textbox.evaluate((element, position) => {
    document.getSelection()!.collapse(element.firstChild, position);
  }, offset);
  await nextFrame(page);
}

/**
 * Asserts the texts of the document's blocks, which also asserts their number
 * @param page - Playwright page
 * @param texts - expected texts, in order
 */
async function expectBlocks(page: Page, texts: string[]): Promise<void> {
  await expect(page.getByRole('textbox')).toHaveText(texts);
}

test.describe('native keydown target', () => {
  test('is the blocks holder while the caret is in a text input', async ({ page }) => {
    await mount(page, [{
      type: 'testHeader',
      data: { text: 'Alpha' },
    }]);
    await recordNativeKeydowns(page);

    await page.getByRole('textbox', { name: 'Header' }).click();
    await page.keyboard.press('ArrowLeft');

    expect(await readNativeKeydowns(page, 'ArrowLeft')).toEqual([{
      key: 'ArrowLeft',
      isHolderTarget: true,
      targetTag: 'DIV',
    }]);
  });

  test('is the button while a button inside a block has focus', async ({ page }) => {
    await mount(page, [
      {
        type: 'testHeader',
        data: { text: 'Alpha' },
      },
      {
        type: 'testButton',
        data: {},
      },
    ]);
    await recordNativeKeydowns(page);

    await page.getByRole('textbox', { name: 'Header' }).click();
    await tabTo(page, page.getByRole('button', { name: 'Fixture action' }));
    await page.keyboard.press('Enter');

    expect(await readNativeKeydowns(page, 'Enter')).toEqual([{
      key: 'Enter',
      isHolderTarget: false,
      targetTag: 'BUTTON',
    }]);
  });
});

test.describe('editorjs:keydown', () => {
  test('gives the tool the key, the data key and the caret position', async ({ page }) => {
    await mount(page, [keydownTool('Alpha')]);
    await placeCaret(page, 0, 2);
    await page.keyboard.press('x');

    expect(await readForwardedKeydowns(page, 'x')).toEqual([{
      key: 'x',
      dataKey: 'text',
      range: [2, 2],
      inputs: ['text'],
    }]);
    await expectBlocks(page, ['Alxpha']);
  });

  test('Enter splits the block unless the tool cancels it', async ({ page }) => {
    await mount(page, [keydownTool('Alpha')]);

    await claimKeys(page, ['Enter']);
    await placeCaret(page, 0, 2);
    await page.keyboard.press('Enter');
    await nextFrame(page);
    await expectBlocks(page, ['Alpha']);

    await claimKeys(page, []);
    await page.keyboard.press('Enter');
    await expectBlocks(page, ['Al', 'pha']);
  });

  test('Tab keeps focus in the editor when the tool cancels it', async ({ page }) => {
    await mount(page, [keydownTool('Alpha')]);
    await claimKeys(page, ['Tab']);
    await placeCaret(page, 0, 2);

    await page.keyboard.press('Tab');
    await expect(page.locator('.ejs-blocks')).toBeFocused();

    await claimKeys(page, []);
    await page.keyboard.press('Tab');
    await expect(page.locator('.ejs-blocks')).not.toBeFocused();
  });

  for (const { key, offset, merged } of [
    {
      key: 'Backspace',
      offset: 0,
      merged: ['AlphaBeta', 'Gamma'],
    },
    {
      key: 'Delete',
      offset: 'Beta'.length,
      merged: ['Alpha', 'BetaGamma'],
    },
  ]) {
    test(`${key} at the block's edge merges it unless the tool cancels it`, async ({ page }) => {
      await mount(page, [paragraph('Alpha'), keydownTool('Beta'), paragraph('Gamma')]);

      await claimKeys(page, [key]);
      await placeCaret(page, 1, offset);
      await page.keyboard.press(key);
      await nextFrame(page);
      expect(await readForwardedKeydowns(page, key)).toHaveLength(1);
      await expectBlocks(page, ['Alpha', 'Beta', 'Gamma']);

      await claimKeys(page, []);
      await page.keyboard.press(key);
      await expectBlocks(page, merged);
    });
  }

  for (const { name, box, left } of [
    {
      name: 'two',
      box: 1,
      left: ['One', '', 'Three', 'After'],
    },
    {
      name: 'three',
      box: 2,
      left: ['One', 'Two', '', 'After'],
    },
  ]) {
    test(`a triple-click on input "${name}" of a block selects only that input`, async ({ page }) => {
      await mount(page, [
        {
          type: 'testThreeInputs',
          data: {
            one: 'One',
            two: 'Two',
            three: 'Three',
          },
        },
        paragraph('After'),
      ]);
      await claimKeys(page, []);
      await page.getByRole('textbox').nth(box)
        .click({ clickCount: 3 });
      await page.keyboard.press('Backspace');

      const keydowns = await readForwardedKeydowns(page, 'Backspace');

      expect(keydowns).toHaveLength(1);
      expect(keydowns[0].inputs).toEqual([name]);
      await expectBlocks(page, left);
    });
  }

  test.describe('with the caret in the tool and focus on a button in another block', () => {
    test.beforeEach(async ({ page }) => {
      await mount(page, [
        keydownTool('Alpha'),
        {
          type: 'testButton',
          data: {},
        },
      ]);
      await claimKeys(page, ['Enter']);
      await placeCaret(page, 0, 2);
      await tabTo(page, page.getByRole('button', { name: 'Fixture action' }));

      /**
       * The selection stays behind in the tool's input, which is what makes this case dangerous
       */
      expect(await page.getByRole('textbox').evaluate(input => input.contains(document.getSelection()!.anchorNode))).toBe(true);
    });

    test('the tool does not receive Enter', async ({ page }) => {
      await page.keyboard.press('Enter');
      await nextFrame(page);

      expect(await readForwardedKeydowns(page, 'Enter')).toEqual([]);
    });

    test('Enter activates the button and leaves the tool\'s block alone', async ({ page, browserName }) => {
      /**
       * Firefox does the same in a plain `contenteditable` without the editor. A button under
       * `contenteditable="false"` is activated as usual
       */
      test.fail(browserName === 'firefox', 'Firefox sends Enter on a button inside editable content to the editing host as beforeinput');

      await page.keyboard.press('Enter');

      await expect(page.getByRole('button', { name: 'Fixture action' })).toHaveAttribute('data-clicks', '1');
      await expectBlocks(page, ['Alpha']);
    });
  });

  test('a shortcut runs unless the tool cancels its key', async ({ page }) => {
    await mount(page, [keydownTool('Alpha')]);
    await page.evaluate(() => {
      const fixture = window as unknown as FixtureWindow;

      fixture.shortcutCalls = 0;
      fixture.editorApi.plugins.shortcuts?.register('CMD+K', () => {
        fixture.shortcutCalls++;
      });
    });
    const readCalls = (): Promise<number> => page.evaluate(() => (window as unknown as FixtureWindow).shortcutCalls);

    await claimKeys(page, ['k']);
    await placeCaret(page, 0, 2);
    await page.keyboard.press('ControlOrMeta+k');
    expect(await readForwardedKeydowns(page, 'k')).toHaveLength(1);
    expect(await readCalls()).toBe(0);

    await claimKeys(page, []);
    await page.keyboard.press('ControlOrMeta+k');
    expect(await readCalls()).toBe(1);
  });
});
