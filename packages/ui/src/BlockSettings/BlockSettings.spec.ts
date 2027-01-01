import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { BlockId, CoreConfigValidated, EditorAPI } from '@editorjs/sdk';
import { EventBus } from '@editorjs/sdk';
import { BlockSettingsUI } from './BlockSettings.js';
import { BlockSettingsOpenUIEvent } from './events/index.js';
import type { BlockSettingsRenderedUIEventPayload } from './events/index.js';
import { BlockSelectedUIEvent } from '../Blocks/events/index.js';
import type { SelectedBlock } from '../Blocks/Blocks.js';
import { ToolboxClosedUIEvent, ToolboxOpenedUIEvent } from '../Toolbox/events/index.js';
import type { BlockSettingsProvider } from './BlockSettings.js';

/**
 * Blocks the fake document is made of
 */
interface StubBlock {
  /** Block id */
  id: string;
  /** Tool name */
  name: string;
}

const defaultBlocks: StubBlock[] = [
  {
    id: 'block-0',
    name: 'paragraph',
  },
  {
    id: 'block-1',
    name: 'paragraph',
  },
  {
    id: 'block-2',
    name: 'image',
  },
];

/**
 * A position no block occupies, so `getIdByIndex` resolves to nothing
 */
const MISSING_BLOCK_INDEX = 99;

/** How long the deliberately slow provider takes, so a stale build would land last. */
const SLOW_PROVIDER_MS = 20;

/** Long enough for both overlapping requests to have settled. */
const BOTH_REQUESTS_SETTLED_MS = 50;

/** Longer than the default budget, so a provider needing it has to ask. */
const SLOW_PROVIDER_ASKED_FOR_MS = 900;

/** Well past whatever the provider timeout is set to, advanced over on fake timers. */
const PAST_PROVIDER_TIMEOUT_MS = 10_000;

/**
 * Lets the queued provider promises settle. Opening is asynchronous because a provider may
 * return a promise, so nothing about the rendered menu can be asserted synchronously
 */
async function flush(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0));
}

/**
 * Builds a plugin instance over a fake editor
 * @param blocks - blocks the fake document consists of
 */
function setup(blocks: StubBlock[] = defaultBlocks): {
  /** Instance under test */
  plugin: BlockSettingsUI;
  /** Event bus the instance is wired to */
  eventBus: EventBus;
  /** Element the plugin announced via its rendered event */
  element: HTMLElement;
  /** Button the plugin announced via its rendered event */
  button: HTMLButtonElement;
  /** Fake editor API */
  api: EditorAPI;
  /** The mock backing `api.blocks.getIdByIndex` */
  getIdByIndex: jest.Mock<(index: number) => string | undefined>;
  /** Reports a block as selected, as `BlocksUI` does: by event, and through its public API */
  select: (index: number) => void;
} {
  const eventBus = new EventBus();
  const holder = document.createElement('div');

  const getIdByIndex = jest.fn((index: number) => blocks[index]?.id);

  /**
   * What the blocks plugin would answer with. Driven only through the selection helpers, so this
   * fake cannot come to disagree with the events the plugin is given
   */
  let selected: SelectedBlock | undefined;

  const api = {
    blocks: {
      getIdByIndex,
      getIndexById: jest.fn((id: string) => blocks.findIndex(block => block.id === id)),
      /**
       * Read fresh each time, so a test can mutate the block list between opens
       */
      getToolByIndex: jest.fn((index: number) => blocks[index]?.name),
    },
    plugins: {
      blocksUI: {
        getSelectedBlock: () => selected,
      },
    },
  } as unknown as EditorAPI;

  let element: HTMLElement | undefined;
  let button: HTMLButtonElement | undefined;

  /**
   * Captures the element the plugin announces, which is what the toolbar would mount
   * @param event - the plugin's rendered event
   */
  function captureElement(event: CustomEvent): void {
    const detail = event.detail as BlockSettingsRenderedUIEventPayload;

    element = detail.blockSettings;
    button = detail.button as HTMLButtonElement;
  }

  eventBus.addEventListener('ui:block-settings:rendered', captureElement);

  const plugin = new BlockSettingsUI({
    api,
    eventBus,
    /**
     * The plugin reads a single field off the config, so the rest of the validated
     * shape is not worth standing up here
     */
    config: { holder } as unknown as CoreConfigValidated,
  });

  if (element === undefined || button === undefined) {
    throw new Error('BlockSettingsUI did not announce its element and button');
  }

  holder.appendChild(button);
  holder.appendChild(element);

  /**
   * Attached for real: jsdom only moves focus to elements that are in the document, and
   * the popover's focus handling is part of what these tests assert
   */
  document.body.appendChild(holder);

  return {
    /**
     * Reports a block as selected the way `BlocksUI` does: by event, and through its public API
     * @param index - position of the block to report
     */
    select: (index: number): void => {
      const block = document.createElement('div');

      selected = {
        block,
        id: blocks[index]?.id as BlockId,
      };

      eventBus.dispatchEvent(new BlockSelectedUIEvent({
        block,
        index,
      }));
    },
    plugin,
    eventBus,
    element,
    button,
    api,
    getIdByIndex,
  };
}

/**
 * Titles of the menu items currently rendered, in document order
 * @param element - the plugin's root element
 */
function itemTitles(element: HTMLElement): string[] {
  return [...element.querySelectorAll('[role="menuitem"]')].map(item => item.textContent?.trim() ?? '');
}

/**
 * Number of separators currently rendered
 * @param element - the plugin's root element
 */
function separatorCount(element: HTMLElement): number {
  return element.querySelectorAll('.ce-popover-item-separator').length;
}

/**
 * Clicks a button the way a pointer does -- `HTMLElement.click()` dispatches only the click,
 * and the menu button reads its state on `mousedown`, which a real click always sends first
 * @param button - the menu button under test
 */
function clickButton(button: HTMLButtonElement): void {
  button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  button.click();
}

/**
 * Activates the button the way Enter and Space do: a `keydown`, then a `click`, with no
 * pointer events anywhere in between
 * @param button - control to activate
 */
function activateFromKeyboard(button: HTMLButtonElement): void {
  button.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Enter',
    bubbles: true,
  }));
  button.click();
}

/**
 * Activates the button the way Enter does while the open menu's own keyboard handling owns the
 * key: the default is prevented before the event reaches the button, so no click ever follows
 * @param button - control to activate
 */
function activateFromKeyboardWithoutClick(button: HTMLButtonElement): void {
  /**
   * Claims the key the way ui-kit's flipper does, from a capture listener above the button
   * @param event - the keydown on its way down to the button
   */
  const claimTheKey = (event: Event): void => {
    event.preventDefault();
  };

  document.addEventListener('keydown', claimTheKey, { capture: true });

  button.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Enter',
    bubbles: true,
    cancelable: true,
  }));

  document.removeEventListener('keydown', claimTheKey, { capture: true });
}

/**
 * Asks the plugin to open settings for a block, then lets the providers settle
 * @param eventBus - bus to dispatch on
 * @param index - block position to open settings for
 */
async function open(eventBus: EventBus, index: number): Promise<void> {
  eventBus.dispatchEvent(new BlockSettingsOpenUIEvent({ index }));

  await flush();
}

describe('BlockSettingsUI', () => {
  let instance: ReturnType<typeof setup>;

  beforeEach(() => {
    document.body.innerHTML = '';
    instance = setup();
  });

  describe('plugin contract', () => {
    it('should be named block-settings', () => {
      expect(BlockSettingsUI.name).toBe('block-settings');
    });

    it('should expose register and close as its public API', () => {
      expect(typeof instance.plugin.publicApi.register).toBe('function');
      expect(typeof instance.plugin.publicApi.close).toBe('function');
    });
  });

  describe('opening', () => {
    it('should resolve the target block id from the reported index', async () => {
      const provider = jest.fn<BlockSettingsProvider>(() => undefined);

      instance.plugin.publicApi.register(provider);

      await open(instance.eventBus, 1);

      expect(instance.getIdByIndex).toHaveBeenCalledWith(1);
      expect(provider).toHaveBeenCalledWith(expect.objectContaining({ blockId: 'block-1' }));
    });

    it('should hand providers the block index and tool alongside its id', async () => {
      const provider = jest.fn<BlockSettingsProvider>(() => undefined);

      instance.plugin.publicApi.register(provider);

      await open(instance.eventBus, 2);

      expect(provider).toHaveBeenCalledWith({
        blockId: 'block-2' as BlockId,
        blockIndex: 2,
        tool: 'image',
      });
    });

    /**
     * Only reachable if the editor's view of the block disagrees with the Model's, since the id
     * and the tool are read from the same position. An empty name would match no provider while
     * looking like an answer
     */
    it('should leave the tool out when it cannot be determined', async () => {
      const provider = jest.fn<BlockSettingsProvider>(() => undefined);

      instance.plugin.publicApi.register(provider);
      (instance.api.blocks.getToolByIndex as jest.Mock<(index: number) => string | undefined>)
        .mockReturnValue(undefined);

      await open(instance.eventBus, 2);

      expect(provider).toHaveBeenCalledWith({
        blockId: 'block-2' as BlockId,
        blockIndex: 2,
      });
    });

    it('should call providers again on every open, so items reflect current state', async () => {
      let isActive = false;
      const provider = jest.fn<BlockSettingsProvider>(() => ({
        title: 'Anchor',
        isActive,
        onActivate: () => {},
      }));

      instance.plugin.publicApi.register(provider);

      await open(instance.eventBus, 0);
      expect(provider).toHaveBeenCalledTimes(1);

      instance.plugin.publicApi.close();
      isActive = true;

      await open(instance.eventBus, 0);
      expect(provider).toHaveBeenCalledTimes(2);
      expect(provider.mock.results[1].value).toMatchObject({ isActive: true });
    });

    it('should render the items a provider returns', async () => {
      instance.plugin.publicApi.register(() => ({
        title: 'Anchor',
        onActivate: () => {},
      }));

      await open(instance.eventBus, 0);

      expect(itemTitles(instance.element)).toEqual(['Anchor']);
    });

    it('should invoke the handler of an activated item', async () => {
      const onActivate = jest.fn();

      instance.plugin.publicApi.register(() => ({
        title: 'Anchor',
        onActivate,
      }));

      await open(instance.eventBus, 0);
      instance.element.querySelector<HTMLElement>('[role="menuitem"]')?.click();

      expect(onActivate).toHaveBeenCalled();
    });

    it('should accept a provider that returns a promise', async () => {
      instance.plugin.publicApi.register(() => Promise.resolve({
        title: 'Async',
        onActivate: () => {},
      }));

      await open(instance.eventBus, 0);

      expect(itemTitles(instance.element)).toEqual(['Async']);
    });
  });

  describe('ordering', () => {
    it('should order contributions by order then registration, separating providers', async () => {
      instance.plugin.publicApi.register(() => ({
        title: 'Last',
        onActivate: () => {},
      }), { order: 1000 });
      instance.plugin.publicApi.register(() => ({
        title: 'First',
        onActivate: () => {},
      }));

      await open(instance.eventBus, 0);

      expect(itemTitles(instance.element)).toEqual(['First', 'Last']);
      expect(separatorCount(instance.element)).toBe(1);
    });

    it('should break ties by registration order', async () => {
      instance.plugin.publicApi.register(() => ({
        title: 'Registered first',
        onActivate: () => {},
      }));
      instance.plugin.publicApi.register(() => ({
        title: 'Registered second',
        onActivate: () => {},
      }));

      await open(instance.eventBus, 0);

      expect(itemTitles(instance.element)).toEqual(['Registered first', 'Registered second']);
    });

    it('should not emit a separator for a provider that contributes nothing', async () => {
      instance.plugin.publicApi.register(ctx => (ctx.tool === 'image'
        ? undefined
        : {
            title: 'Only for text',
            onActivate: () => {},
          }));
      instance.plugin.publicApi.register(() => ({
        title: 'Always',
        onActivate: () => {},
      }));

      await open(instance.eventBus, 2);

      expect(itemTitles(instance.element)).toEqual(['Always']);
      expect(separatorCount(instance.element)).toBe(0);
    });

    it('should treat an empty array as no contribution', async () => {
      instance.plugin.publicApi.register(() => []);
      instance.plugin.publicApi.register(() => ({
        title: 'Always',
        onActivate: () => {},
      }));

      await open(instance.eventBus, 0);

      expect(itemTitles(instance.element)).toEqual(['Always']);
      expect(separatorCount(instance.element)).toBe(0);
    });
  });

  describe('unregistering', () => {
    it('should stop invoking a provider once it is unregistered', async () => {
      const provider = jest.fn<BlockSettingsProvider>(() => ({
        title: 'Anchor',
        onActivate: () => {},
      }));

      const unregister = instance.plugin.publicApi.register(provider);

      unregister();

      await open(instance.eventBus, 0);

      expect(provider).not.toHaveBeenCalled();
      expect(itemTitles(instance.element)).toEqual([]);
    });
  });

  describe('events', () => {
    it('should dispatch opened once the menu is populated', async () => {
      const onOpened = jest.fn();

      instance.eventBus.addEventListener('ui:block-settings:opened', onOpened);
      instance.plugin.publicApi.register(() => ({
        title: 'Anchor',
        onActivate: () => {},
      }));

      await open(instance.eventBus, 1);

      expect(onOpened).toHaveBeenCalledTimes(1);
    });

    it('should dispatch closed when closed through the public API', async () => {
      const onClosed = jest.fn();

      instance.eventBus.addEventListener('ui:block-settings:closed', onClosed);
      instance.plugin.publicApi.register(() => ({
        title: 'Anchor',
        onActivate: () => {},
      }));

      await open(instance.eventBus, 0);
      instance.plugin.publicApi.close();

      expect(onClosed).toHaveBeenCalledTimes(1);
    });
  });

  describe('nothing to show', () => {
    it('should not open when every provider contributes nothing', async () => {
      const onOpened = jest.fn();

      instance.eventBus.addEventListener('ui:block-settings:opened', onOpened);
      instance.plugin.publicApi.register(() => undefined);

      await open(instance.eventBus, 0);

      expect(onOpened).not.toHaveBeenCalled();
      expect(itemTitles(instance.element)).toEqual([]);
    });

    it('should not open when no provider is registered', async () => {
      const onOpened = jest.fn();

      instance.eventBus.addEventListener('ui:block-settings:opened', onOpened);

      await open(instance.eventBus, 0);

      expect(onOpened).not.toHaveBeenCalled();
    });

    it('should do nothing when the index resolves to no block', async () => {
      const provider = jest.fn<BlockSettingsProvider>(() => ({
        title: 'Anchor',
        onActivate: () => {},
      }));
      const onOpened = jest.fn();

      instance.eventBus.addEventListener('ui:block-settings:opened', onOpened);
      instance.plugin.publicApi.register(provider);

      await open(instance.eventBus, MISSING_BLOCK_INDEX);

      expect(provider).not.toHaveBeenCalled();
      expect(onOpened).not.toHaveBeenCalled();
      expect(itemTitles(instance.element)).toEqual([]);
    });
  });

  describe('a failing provider', () => {
    let reportedErrors: jest.SpiedFunction<typeof console.error>;

    beforeEach(() => {
      reportedErrors = jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
      reportedErrors.mockRestore();
    });

    it('should skip a provider that throws and keep the rest of the menu', async () => {
      instance.plugin.publicApi.register(() => {
        throw new Error('third-party provider blew up');
      });
      instance.plugin.publicApi.register(() => ({
        title: 'Healthy',
        onActivate: () => {},
      }));

      await open(instance.eventBus, 0);

      expect(itemTitles(instance.element)).toEqual(['Healthy']);
    });

    /**
     * `isActive` is called not by this plugin but by ui-kit, as it renders the item -- long after the provider's own
     * error handling has returned. Left there, a throwing callback aborts the popover and no menu opens at all
     */
    it('should keep the rest of the menu when an isActive callback throws', async () => {
      instance.plugin.publicApi.register(() => ({
        title: 'Faulty',
        isActive: () => {
          throw new Error('isActive blew up');
        },
        onActivate: () => {},
      }));
      instance.plugin.publicApi.register(() => ({
        title: 'Healthy',
        onActivate: () => {},
      }));

      await open(instance.eventBus, 0);

      expect(itemTitles(instance.element)).toEqual(['Healthy']);
      expect(instance.button.getAttribute('aria-expanded')).toBe('true');
    });

    it('should report an isActive failure as the provider failing', async () => {
      instance.plugin.publicApi.register(() => ({
        title: 'Faulty',
        isActive: () => {
          throw new Error('isActive blew up');
        },
        onActivate: () => {},
      }));
      instance.plugin.publicApi.register(() => ({
        title: 'Healthy',
        onActivate: () => {},
      }));

      await open(instance.eventBus, 0);

      expect(reportedErrors).toHaveBeenCalledWith(
        expect.stringContaining('provider failed'),
        expect.any(Error)
      );
    });

    it('should keep the rest of the menu when a nested isActive callback throws', async () => {
      instance.plugin.publicApi.register(() => ({
        title: 'Faulty parent',
        children: {
          items: [{
            title: 'Faulty child',
            isActive: () => {
              throw new Error('isActive blew up');
            },
            onActivate: () => {},
          }],
        },
      }));
      instance.plugin.publicApi.register(() => ({
        title: 'Healthy',
        onActivate: () => {},
      }));

      await open(instance.eventBus, 0);

      expect(itemTitles(instance.element)).toEqual(['Healthy']);
    });

    it('should still honour an isActive callback that works', async () => {
      instance.plugin.publicApi.register(() => [
        {
          title: 'Active',
          isActive: () => true,
          onActivate: () => {},
        },
        {
          title: 'Inactive',
          isActive: () => false,
          onActivate: () => {},
        },
      ]);

      await open(instance.eventBus, 0);

      const active = [...instance.element.querySelectorAll('[role="menuitem"]')]
        .filter(item => item.classList.toString().includes('active'))
        .map(item => item.textContent?.trim());

      expect(active).toEqual(['Active']);
    });

    /**
     * `onActivate` runs inside ui-kit's click handler, well after the provider returned. A throw
     * there escapes into the popover, which abandons the rest of its activation sequence --
     * `closeOnActivate` among it, since that runs after the handler
     */
    it('should report an onActivate that throws rather than let it escape', async () => {
      instance.plugin.publicApi.register(() => ({
        title: 'Faulty',
        closeOnActivate: true,
        onActivate: () => {
          throw new Error('onActivate blew up');
        },
      }));

      await open(instance.eventBus, 0);
      instance.element.querySelector<HTMLElement>('[role="menuitem"]')?.click();

      expect(reportedErrors).toHaveBeenCalledWith(
        expect.stringContaining('failed on activation'),
        expect.any(Error)
      );
    });

    it('should still invoke a handler that works', async () => {
      const onActivate = jest.fn();

      instance.plugin.publicApi.register(() => ({
        title: 'Anchor',
        onActivate,
      }));

      await open(instance.eventBus, 0);
      instance.element.querySelector<HTMLElement>('[role="menuitem"]')?.click();

      expect(onActivate).toHaveBeenCalledTimes(1);
      expect(reportedErrors).not.toHaveBeenCalled();
    });

    it('should skip a provider whose promise rejects', async () => {
      instance.plugin.publicApi.register(() => Promise.reject(new Error('async blow-up')));
      instance.plugin.publicApi.register(() => ({
        title: 'Healthy',
        onActivate: () => {},
      }));

      await open(instance.eventBus, 0);

      expect(itemTitles(instance.element)).toEqual(['Healthy']);
    });

    it('should report the failure rather than swallowing it', async () => {
      const failure = new Error('third-party provider blew up');

      instance.plugin.publicApi.register(() => {
        throw failure;
      });

      await open(instance.eventBus, 0);

      expect(reportedErrors).toHaveBeenCalledWith(expect.stringContaining('provider failed'), failure);
    });

    it('should skip a provider that never settles rather than never opening', async () => {
      jest.useFakeTimers();

      try {
        instance.plugin.publicApi.register(() => new Promise<never>(() => {}));
        instance.plugin.publicApi.register(() => ({
          title: 'Healthy',
          onActivate: () => {},
        }));

        instance.eventBus.dispatchEvent(new BlockSettingsOpenUIEvent({ index: 0 }));

        await jest.advanceTimersByTimeAsync(PAST_PROVIDER_TIMEOUT_MS);

        /**
         * `Promise.all` has no floor of its own, so before the timeout this menu did not open
         * at all -- and no later attempt could, because each one waited on the same provider
         */
        expect(itemTitles(instance.element)).toEqual(['Healthy']);
        expect(reportedErrors).toHaveBeenCalledWith(
          expect.stringContaining('provider failed'),
          expect.objectContaining({ message: expect.stringContaining('did not return') })
        );
      } finally {
        jest.useRealTimers();
      }
    });

    /**
     * The default is a backstop for providers that answer locally. One that genuinely needs
     * longer says so at registration rather than every menu waiting on its account
     */
    it('should wait as long as a provider asked to be waited for', async () => {
      jest.useFakeTimers();

      try {
        instance.plugin.publicApi.register(
          () => new Promise(resolve => setTimeout(() => resolve({
            title: 'Slow',
            onActivate: () => {},
          }), SLOW_PROVIDER_ASKED_FOR_MS)),
          { timeout: SLOW_PROVIDER_ASKED_FOR_MS * 2 }
        );

        instance.eventBus.dispatchEvent(new BlockSettingsOpenUIEvent({ index: 0 }));

        await jest.advanceTimersByTimeAsync(SLOW_PROVIDER_ASKED_FOR_MS * 2);

        expect(itemTitles(instance.element)).toEqual(['Slow']);
        expect(reportedErrors).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it('should give up on a provider sooner when it asked for less', async () => {
      jest.useFakeTimers();

      try {
        // Comfortably inside the default, so only the budget it asked for can cut it off.
        instance.plugin.publicApi.register(
          () => new Promise(resolve => setTimeout(() => resolve({
            title: 'Slow',
            onActivate: () => {},
          }), SLOW_PROVIDER_MS)),
          { timeout: 1 }
        );
        instance.plugin.publicApi.register(() => ({
          title: 'Healthy',
          onActivate: () => {},
        }));

        instance.eventBus.dispatchEvent(new BlockSettingsOpenUIEvent({ index: 0 }));

        await jest.advanceTimersByTimeAsync(SLOW_PROVIDER_ASKED_FOR_MS);

        expect(itemTitles(instance.element)).toEqual(['Healthy']);
      } finally {
        jest.useRealTimers();
      }
    });

    it('should not emit a separator for the provider it skipped', async () => {
      instance.plugin.publicApi.register(() => {
        throw new Error('blew up');
      });
      instance.plugin.publicApi.register(() => ({
        title: 'Healthy',
        onActivate: () => {},
      }));

      await open(instance.eventBus, 0);

      expect(separatorCount(instance.element)).toBe(0);
    });
  });

  describe('superseded and empty requests', () => {
    it('should close an open menu when the next request resolves to no block', async () => {
      const onClosed = jest.fn();

      instance.plugin.publicApi.register(() => ({
        title: 'Anchor',
        onActivate: () => {},
      }));

      await open(instance.eventBus, 0);
      expect(itemTitles(instance.element)).toEqual(['Anchor']);

      instance.eventBus.addEventListener('ui:block-settings:closed', onClosed);

      await open(instance.eventBus, MISSING_BLOCK_INDEX);

      expect(onClosed).toHaveBeenCalledTimes(1);
    });

    it('should close an open menu when every provider opts out of the next block', async () => {
      const onClosed = jest.fn();

      instance.plugin.publicApi.register(ctx => (ctx.tool === 'image'
        ? undefined
        : {
            title: 'Only text',
            onActivate: () => {},
          }));

      await open(instance.eventBus, 0);
      expect(itemTitles(instance.element)).toEqual(['Only text']);

      instance.eventBus.addEventListener('ui:block-settings:closed', onClosed);

      await open(instance.eventBus, 2);

      // Left open, it would be showing block 0's settings while claiming to be block 2's.
      expect(onClosed).toHaveBeenCalledTimes(1);
    });

    it('should abandon a build in flight when the menu is closed', async () => {
      const onOpened = jest.fn();

      instance.eventBus.addEventListener('ui:block-settings:opened', onOpened);

      instance.plugin.publicApi.register(async () => {
        await new Promise(resolve => setTimeout(resolve, SLOW_PROVIDER_MS));

        return {
          title: 'Anchor',
          onActivate: () => {},
        };
      });

      instance.eventBus.dispatchEvent(new BlockSettingsOpenUIEvent({ index: 0 }));

      /**
       * Closing lands inside the build window, where `#isOpen` is still false because the
       * provider has not returned. A close that only looked at `#isOpen` did nothing here, and
       * the menu then opened a moment after the caller had asked for it to be gone
       */
      instance.plugin.publicApi.close();

      await new Promise(resolve => setTimeout(resolve, BOTH_REQUESTS_SETTLED_MS));

      expect(onOpened).not.toHaveBeenCalled();
      expect(itemTitles(instance.element)).toEqual([]);
    });

    it('should abandon a build in flight when the open menu is dismissed', async () => {
      const onOpened = jest.fn();

      instance.plugin.publicApi.register(async (ctx) => {
        if (ctx.blockIndex === 1) {
          await new Promise(resolve => setTimeout(resolve, SLOW_PROVIDER_MS));
        }

        return {
          title: `For ${ctx.blockId}`,
          onActivate: () => {},
        };
      });

      await open(instance.eventBus, 0);
      expect(itemTitles(instance.element)).toEqual(['For block-0']);

      instance.eventBus.addEventListener('ui:block-settings:opened', onOpened);

      // A replacement menu is requested, and its provider has not returned yet.
      instance.eventBus.dispatchEvent(new BlockSettingsOpenUIEvent({ index: 1 }));

      /**
       * Escape and a click outside reach `#handleClosed` straight from the popover, without
       * passing through `#close()`. Only that path invalidated a pending build, so a dismissed
       * menu came back as soon as the replacement's provider returned
       */
      document.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
      }));

      await new Promise(resolve => setTimeout(resolve, BOTH_REQUESTS_SETTLED_MS));

      expect(onOpened).not.toHaveBeenCalled();
    });

    it('should abandon a build in flight when the selection moves to another block', async () => {
      const onOpened = jest.fn();

      instance.eventBus.addEventListener('ui:block-settings:opened', onOpened);

      instance.plugin.publicApi.register(async (ctx) => {
        await new Promise(resolve => setTimeout(resolve, SLOW_PROVIDER_MS));

        return {
          title: `For ${ctx.blockId}`,
          onActivate: () => {},
        };
      });

      instance.eventBus.dispatchEvent(new BlockSettingsOpenUIEvent({ index: 0 }));

      /**
       * `#isOpen` is still false while the providers run, so selection is still being followed.
       * The build for block 0 would otherwise finish and put block 0's actions beside block 1
       */
      instance.eventBus.dispatchEvent(new BlockSelectedUIEvent({
        block: document.createElement('div'),
        index: 1,
      }));

      await new Promise(resolve => setTimeout(resolve, BOTH_REQUESTS_SETTLED_MS));

      expect(onOpened).not.toHaveBeenCalled();
      expect(itemTitles(instance.element)).toEqual([]);
    });

    it('should let the newest request win when two overlap', async () => {
      const onOpened = jest.fn();

      instance.eventBus.addEventListener('ui:block-settings:opened', onOpened);

      /**
       * Block 0's provider resolves a tick later than block 1's, so without a guard the
       * stale build would land last and render the wrong block's menu
       */
      instance.plugin.publicApi.register(async (ctx) => {
        if (ctx.blockIndex === 0) {
          await new Promise(resolve => setTimeout(resolve, SLOW_PROVIDER_MS));
        }

        return {
          title: `For ${ctx.blockId}`,
          onActivate: () => {},
        };
      });

      instance.eventBus.dispatchEvent(new BlockSettingsOpenUIEvent({ index: 0 }));
      instance.eventBus.dispatchEvent(new BlockSettingsOpenUIEvent({ index: 1 }));

      await new Promise(resolve => setTimeout(resolve, BOTH_REQUESTS_SETTLED_MS));

      expect(itemTitles(instance.element)).toEqual(['For block-1']);
      expect(onOpened).toHaveBeenCalledTimes(1);
    });
  });

  describe('its button', () => {
    /**
     * Reports a block as hovered, which is what the button opens settings for
     * @param index - position of the block
     */
    function selectBlock(index: number): void {
      instance.select(index);
    }

    /**
     * Announces the toolbox as open, which is when the toolbar stops following the selection
     */
    function openToolbox(): void {
      instance.eventBus.dispatchEvent(new ToolboxOpenedUIEvent({}));
    }

    /**
     * Announces the toolbox as closed, releasing the toolbar
     */
    function closeToolbox(): void {
      instance.eventBus.dispatchEvent(new ToolboxClosedUIEvent({}));
    }

    it('should announce a button alongside the menu', () => {
      expect(instance.button.tagName).toBe('BUTTON');
    });

    it('should not submit a form it happens to sit inside', () => {
      /**
       * A button defaults to `submit`, and an editor mounted inside a form would then post it
       * on every click of this control
       */
      expect(instance.button.type).toBe('button');
    });

    it('should close the menu when activated again from the keyboard', async () => {
      const onClosed = jest.fn();
      const provider = jest.fn(() => ({
        title: 'Anchor',
        onActivate: () => {},
      }));

      instance.plugin.publicApi.register(provider);
      instance.eventBus.addEventListener('ui:block-settings:closed', onClosed);

      selectBlock(0);

      clickButton(instance.button);
      await flush();

      expect(instance.button.getAttribute('aria-expanded')).toBe('true');
      expect(provider).toHaveBeenCalledTimes(1);

      /**
       * Enter and Space send a `click` with no `mousedown`, so the snapshot taken on pointer
       * down says "closed" however long the menu has been open. Read only from that, the
       * button built the menu a second time instead of dismissing it -- the toggle worked for
       * a mouse and not for a keyboard
       */
      activateFromKeyboard(instance.button);
      await flush();

      expect(instance.button.getAttribute('aria-expanded')).toBe('false');
      expect(onClosed).toHaveBeenCalledTimes(1);
      expect(provider).toHaveBeenCalledTimes(1);
    });

    /**
     * The menu's own keyboard handling claims Enter and prevents the click the activation would
     * otherwise produce, so the keydown is the only thing the button gets to act on
     */
    it('should close the menu from the keyboard when no click follows', async () => {
      instance.plugin.publicApi.register(() => ({
        title: 'Anchor',
        onActivate: () => {},
      }));

      selectBlock(0);
      clickButton(instance.button);
      await flush();

      expect(instance.button.getAttribute('aria-expanded')).toBe('true');

      activateFromKeyboardWithoutClick(instance.button);
      await flush();

      expect(instance.button.getAttribute('aria-expanded')).toBe('false');
    });

    it('should not re-open the menu when a prevented key arrives with it closed', async () => {
      const provider = jest.fn<BlockSettingsProvider>(() => ({
        title: 'Anchor',
        onActivate: () => {},
      }));

      instance.plugin.publicApi.register(provider);

      selectBlock(0);
      activateFromKeyboardWithoutClick(instance.button);
      await flush();

      expect(provider).not.toHaveBeenCalled();
      expect(instance.button.getAttribute('aria-expanded')).toBe('false');
    });

    /**
     * The route the review asked about: the caret leaves the block the menu belongs to, and the
     * menu is reopened without a pointer ever being used
     */
    it('should open for the skipped selection when reopened from the keyboard', async () => {
      instance.plugin.publicApi.register(ctx => ({
        title: `For ${ctx.blockId}`,
        onActivate: () => {},
      }));

      selectBlock(0);
      clickButton(instance.button);
      await flush();

      selectBlock(2);
      instance.plugin.publicApi.close();

      activateFromKeyboard(instance.button);
      await flush();

      expect(itemTitles(instance.element)).toEqual(['For block-2']);
    });

    it('should open from the keyboard when the menu is closed', async () => {
      instance.plugin.publicApi.register(() => ({
        title: 'Anchor',
        onActivate: () => {},
      }));

      selectBlock(0);

      activateFromKeyboard(instance.button);
      await flush();

      expect(itemTitles(instance.element)).toEqual(['Anchor']);
      expect(instance.button.getAttribute('aria-expanded')).toBe('true');
    });

    it('should carry an accessible name and advertise the menu it controls', () => {
      expect(instance.button.getAttribute('aria-label')).toBe('Block settings');
      expect(instance.button.getAttribute('aria-haspopup')).toBe('menu');
      expect(instance.button.getAttribute('aria-expanded')).toBe('false');
    });

    it('should open the menu for the block it is following', async () => {
      instance.plugin.publicApi.register(ctx => ({
        title: `For ${ctx.blockId}`,
        onActivate: () => {},
      }));

      selectBlock(1);
      clickButton(instance.button);
      await flush();

      expect(itemTitles(instance.element)).toEqual(['For block-1']);
    });

    it('should follow the menu state with aria-expanded', async () => {
      instance.plugin.publicApi.register(() => ({
        title: 'Anchor',
        onActivate: () => {},
      }));

      selectBlock(0);
      clickButton(instance.button);
      await flush();

      expect(instance.button.getAttribute('aria-expanded')).toBe('true');

      instance.plugin.publicApi.close();

      expect(instance.button.getAttribute('aria-expanded')).toBe('false');
    });

    it('should hold focus before the menu is asked to open', async () => {
      instance.plugin.publicApi.register(() => ({
        title: 'Anchor',
        onActivate: () => {},
      }));

      selectBlock(0);
      clickButton(instance.button);
      await flush();

      // Safari leaves a clicked button unfocused, and the popover would then have nowhere
      // to return focus to when it closes.
      expect(document.activeElement).toBe(instance.button);
    });

    it('should close the menu it opened when activated again', async () => {
      instance.plugin.publicApi.register(() => ({
        title: 'Anchor',
        onActivate: () => {},
      }));

      selectBlock(0);
      clickButton(instance.button);
      await flush();

      expect(instance.button.getAttribute('aria-expanded')).toBe('true');

      // A menu button dismisses the menu it opened; without this the second click rebuilt it
      // in place and left no way to close it from the control that advertises it.
      clickButton(instance.button);
      await flush();

      expect(instance.button.getAttribute('aria-expanded')).toBe('false');
    });

    it('should not rebuild the menu when it is being closed', async () => {
      const provider = jest.fn(() => ({
        title: 'Anchor',
        onActivate: () => {},
      }));

      instance.plugin.publicApi.register(provider);

      selectBlock(0);
      clickButton(instance.button);
      await flush();

      expect(provider).toHaveBeenCalledTimes(1);

      clickButton(instance.button);
      await flush();

      expect(provider).toHaveBeenCalledTimes(1);
    });

    it('should open again after it was toggled closed', async () => {
      instance.plugin.publicApi.register(() => ({
        title: 'Anchor',
        onActivate: () => {},
      }));

      selectBlock(0);
      clickButton(instance.button);
      await flush();
      clickButton(instance.button);
      await flush();
      clickButton(instance.button);
      await flush();

      expect(instance.button.getAttribute('aria-expanded')).toBe('true');
      expect(itemTitles(instance.element)).toEqual(['Anchor']);
    });

    it('should not re-target while its menu is open', async () => {
      instance.plugin.publicApi.register(ctx => ({
        title: `For ${ctx.blockId}`,
        onActivate: () => {},
      }));

      selectBlock(0);
      clickButton(instance.button);
      await flush();

      // The menu belongs to block 0; a selection arriving now must not move it underneath.
      selectBlock(2);
      await flush();

      expect(itemTitles(instance.element)).toEqual(['For block-0']);
    });

    /**
     * Nothing announces that selection a second time, so dropping it left the button acting on a
     * block the caret had already left -- which is what clicking into another block does, since
     * the caret moves on mousedown and the popover only closes on the click
     */
    it('should take the selection it skipped once its menu closes', async () => {
      instance.plugin.publicApi.register(ctx => ({
        title: `For ${ctx.blockId}`,
        onActivate: () => {},
      }));

      selectBlock(0);
      clickButton(instance.button);
      await flush();

      selectBlock(2);
      instance.plugin.publicApi.close();

      clickButton(instance.button);
      await flush();

      expect(itemTitles(instance.element)).toEqual(['For block-2']);
    });

    /**
     * The toolbar holds its position while the toolbox is open, so the button stays beside one block: a target that
     * moved out from under it would open one block's actions next to another's, `Delete` among them
     */
    /**
     * The target was frozen while the toolbox held the toolbar, and the toolbar catches up with
     * the same selection when the toolbox closes -- so both land on the block the caret reached,
     * which is what keeps the button and the block it acts on the same one
     */
    it('should take the selection it skipped once the toolbox closes', async () => {
      instance.plugin.publicApi.register(ctx => ({
        title: `For ${ctx.blockId}`,
        onActivate: () => {},
      }));

      selectBlock(0);
      openToolbox();
      selectBlock(2);
      closeToolbox();

      clickButton(instance.button);
      await flush();

      expect(itemTitles(instance.element)).toEqual(['For block-2']);
    });

    it('should not rebuild the open menu when the toolbox closes under it', async () => {
      instance.plugin.publicApi.register(ctx => ({
        title: `For ${ctx.blockId}`,
        onActivate: () => {},
      }));

      selectBlock(0);
      clickButton(instance.button);
      await flush();

      openToolbox();
      selectBlock(2);
      closeToolbox();

      // The menu is still open, so the target has not moved with the toolbox closing.
      expect(itemTitles(instance.element)).toEqual(['For block-0']);
    });

    it('should follow the selection again once the toolbox closes', async () => {
      instance.plugin.publicApi.register(ctx => ({
        title: `For ${ctx.blockId}`,
        onActivate: () => {},
      }));

      selectBlock(0);
      openToolbox();
      closeToolbox();
      selectBlock(2);

      clickButton(instance.button);
      await flush();

      expect(itemTitles(instance.element)).toEqual(['For block-2']);
    });
  });

  describe('rebuilding an open menu', () => {
    /**
     * `PopoverDesktop.destroy()` hides before it tears down, and hiding emits `Closed`. With the
     * old popover still subscribed, replacing it reported the menu as closed and open again
     */
    it('should not report the menu as closed while it is being replaced', async () => {
      const closed: unknown[] = [];

      instance.eventBus.addEventListener('ui:block-settings:closed', event => closed.push(event));
      instance.plugin.publicApi.register(ctx => ({
        title: `For ${ctx.blockId}`,
        onActivate: () => {},
      }));

      await open(instance.eventBus, 0);

      expect(closed).toHaveLength(0);

      await open(instance.eventBus, 1);

      expect(closed).toHaveLength(0);
      expect(itemTitles(instance.element)).toEqual(['For block-1']);
      expect(instance.button.getAttribute('aria-expanded')).toBe('true');
    });

    it('should still report the menu as closed when it really closes', async () => {
      const closed: unknown[] = [];

      instance.eventBus.addEventListener('ui:block-settings:closed', event => closed.push(event));
      instance.plugin.publicApi.register(() => ({
        title: 'Anchor',
        onActivate: () => {},
      }));

      await open(instance.eventBus, 0);
      instance.plugin.publicApi.close();

      expect(closed).toHaveLength(1);
      expect(instance.button.getAttribute('aria-expanded')).toBe('false');
    });
  });

  describe('a target the document moves', () => {
    /**
     * Reports a selection to a freshly built instance
     * @param target - the instance under test
     * @param index - block position to report as selected
     */
    function select(target: ReturnType<typeof setup>, index: number): void {
      target.select(index);
    }

    /**
     * A collaborator, an undo or a move can insert above the selected block, and none of those
     * report a selection -- so a target held as a position quietly comes to mean another block
     */
    it('should open for the block that was selected, not the position it held', async () => {
      const blocks = [...defaultBlocks];
      const target = setup(blocks);

      target.plugin.publicApi.register(ctx => ({
        title: `For ${ctx.blockId}`,
        onActivate: () => {},
      }));

      select(target, 1);

      blocks.unshift({
        id: 'block-new',
        name: 'paragraph',
      });

      clickButton(target.button);
      await flush();

      expect(itemTitles(target.element)).toEqual(['For block-1']);
    });

    it('should hand providers the position the block holds now', async () => {
      const blocks = [...defaultBlocks];
      const target = setup(blocks);
      const provider = jest.fn<BlockSettingsProvider>(() => undefined);

      target.plugin.publicApi.register(provider);

      select(target, 1);

      blocks.unshift({
        id: 'block-new',
        name: 'paragraph',
      });

      clickButton(target.button);
      await flush();

      expect(provider).toHaveBeenCalledWith(expect.objectContaining({
        blockId: 'block-1',
        blockIndex: 2,
      }));
    });

    it('should not open when the selected block is gone', async () => {
      const blocks = [...defaultBlocks];
      const target = setup(blocks);
      const provider = jest.fn<BlockSettingsProvider>(() => ({
        title: 'Anchor',
        onActivate: () => {},
      }));

      target.plugin.publicApi.register(provider);

      select(target, 1);

      blocks.splice(1, 1);

      clickButton(target.button);
      await flush();

      expect(provider).not.toHaveBeenCalled();
      expect(target.button.getAttribute('aria-expanded')).toBe('false');
    });
  });

  describe('destroy', () => {
    it('should stop answering open requests', async () => {
      const destroyed = setup();
      const provider = jest.fn(() => ({
        title: 'Anchor',
        onActivate: () => {},
      }));

      destroyed.plugin.publicApi.register(provider);

      destroyed.plugin.destroy();

      await open(destroyed.eventBus, 0);

      // The bus outlives the plugin, so a listener left on it would keep building menus into
      // a holder that is no longer on the page.
      expect(provider).not.toHaveBeenCalled();
    });

    it('should abandon a build in flight', async () => {
      const destroyed = setup();
      const onOpened = jest.fn();

      destroyed.eventBus.addEventListener('ui:block-settings:opened', onOpened);

      destroyed.plugin.publicApi.register(async () => {
        await new Promise(resolve => setTimeout(resolve, SLOW_PROVIDER_MS));

        return {
          title: 'Anchor',
          onActivate: () => {},
        };
      });

      destroyed.eventBus.dispatchEvent(new BlockSettingsOpenUIEvent({ index: 0 }));

      // Dropping the listeners stops the next request, not the one already waiting.
      destroyed.plugin.destroy();

      await new Promise(resolve => setTimeout(resolve, BOTH_REQUESTS_SETTLED_MS));

      expect(onOpened).not.toHaveBeenCalled();
      expect(itemTitles(destroyed.element)).toEqual([]);
    });

    it('should stop following block selection', () => {
      const destroyed = setup();

      destroyed.plugin.destroy();

      expect(() => destroyed.eventBus.dispatchEvent(new BlockSelectedUIEvent({
        block: document.createElement('div'),
        index: 1,
      }))).not.toThrow();
    });

    it('should take its button and menu off the page', () => {
      const destroyed = setup();

      destroyed.plugin.destroy();

      expect(destroyed.button.isConnected).toBe(false);
      expect(destroyed.element.isConnected).toBe(false);
    });
  });

  describe('accessibility', () => {
    it('should name the menu from the message catalogue', async () => {
      instance.plugin.publicApi.register(() => ({
        title: 'Anchor',
        onActivate: () => {},
      }));

      await open(instance.eventBus, 0);

      const menu = instance.element.querySelector('[role="menu"]');

      expect(menu?.getAttribute('aria-label')).toBe('Block settings');
    });

    it('should leave no stale items in the accessibility tree when rebuilt smaller', async () => {
      instance.plugin.publicApi.register(ctx => (ctx.tool === 'image'
        ? {
            title: 'Only one',
            onActivate: () => {},
          }
        : [
            {
              title: 'One',
              onActivate: () => {},
            },
            {
              title: 'Two',
              onActivate: () => {},
            },
          ]));

      await open(instance.eventBus, 0);
      expect(itemTitles(instance.element)).toEqual(['One', 'Two']);

      instance.plugin.publicApi.close();
      await open(instance.eventBus, 2);

      expect(itemTitles(instance.element)).toEqual(['Only one']);
    });
  });
});
