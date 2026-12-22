import type {
  BlockTool,
  BlockToolConstructorOptions,
  BlockToolData,
  EditorAPI,
  KeyAddedEvent,
  TextNodeSerialized
} from '@editorjs/sdk';
import { ToolType } from '@editorjs/sdk';
import type { DOMBlockToolAdapter } from '@editorjs/dom-adapters';
import { Paragraph } from '../../src/index.js';

/**
 * Data of the header-like tool
 */
type HeaderData = BlockToolData<Record<'text', TextNodeSerialized>>;

/**
 * Data of the two-input tool
 */
type TwoInputsData = BlockToolData<Record<'title' | 'body', TextNodeSerialized>>;

/**
 * Exposes the editor API of the last created block to the tests, so they can read the model
 * and call API methods the UI doesn't offer
 * @param api - editor API a tool was constructed with
 */
function exposeApi(api: EditorAPI): void {
  Object.assign(window, { editorApi: api });
}

/**
 * Creates a contenteditable text input for a data key
 * @param label - accessible name of the input
 */
function createTextInput(label: string): HTMLDivElement {
  const input = document.createElement('div');

  input.contentEditable = 'true';
  input.setAttribute('role', 'textbox');
  input.setAttribute('aria-label', label);
  input.style.outline = 'none';
  input.style.whiteSpace = 'pre-wrap';

  return input;
}

/**
 * Default paragraph tool that also exposes the editor API
 */
export class FixtureParagraph extends Paragraph {
  /**
   * A class's own `name` would shadow the inherited one, and tools are registered by name
   */
  public static override name = 'paragraph';

  /**
   * @param options - tool constructor options
   */
  constructor(options: ConstructorParameters<typeof Paragraph>[0]) {
    super(options);
    exposeApi(options.api);
  }
}

/**
 * Header-like text tool: one text input, converts to and from plain text through `text`
 */
export class TestHeader implements BlockTool {
  public static type = ToolType.Block as const;

  public static name = 'testHeader';

  public static readonly options = {
    toolbox: {
      title: 'Test header',
      icon: '<svg></svg>',
    },
    conversionConfig: {
      import: 'text',
      export: 'text',
    },
  };

  #wrapper = document.createElement('h2');

  /**
   * @param options - tool constructor options
   */
  constructor({ adapter, api }: BlockToolConstructorOptions<HeaderData, object, DOMBlockToolAdapter>) {
    exposeApi(api);

    adapter.addEventListener('adapter:updated', ((event: KeyAddedEvent) => {
      const input = createTextInput('Header');

      this.#wrapper.append(input);
      adapter.setInput(event.detail.key, input);
    }) as EventListener);

    adapter.registerTextInputKey('text');
  }

  /**
   * Returns the block element
   */
  public render(): HTMLElement {
    return this.#wrapper;
  }
}

/**
 * Header-like tool whose `render()` settles only after the test calls `window.finishSlowRender()`
 */
export class TestSlowHeader extends TestHeader {
  public static override name = 'testSlowHeader';

  /**
   * Returns the block element once the test lets it
   */
  // @ts-expect-error -- render() may return a promise, but TestHeader narrows it to an element
  public override async render(): Promise<HTMLElement> {
    await new Promise<void>((resolve) => {
      Object.assign(window, { finishSlowRender: resolve });
    });

    return super.render();
  }
}

/**
 * Header-like tool whose export ignores the text of its input
 */
export class TestFixedExport extends TestHeader {
  public static override name = 'testFixedExport';

  public static override readonly options = {
    ...TestHeader.options,
    conversionConfig: {
      import: 'text',
      // @ts-expect-error -- export may be a function, but TestHeader narrows it to a key
      export: () => 'E',
    },
  };
}

/**
 * Tool with two text inputs, `title` then `body`, and no conversion config
 */
export class TestTwoInputs implements BlockTool {
  public static type = ToolType.Block as const;

  public static name = 'testTwoInputs';

  public static readonly options = {
    toolbox: {
      title: 'Test two inputs',
      icon: '<svg></svg>',
    },
  };

  #wrapper = document.createElement('div');

  /**
   * @param options - tool constructor options
   */
  constructor({ adapter, api }: BlockToolConstructorOptions<TwoInputsData, object, DOMBlockToolAdapter>) {
    exposeApi(api);

    adapter.addEventListener('adapter:updated', ((event: KeyAddedEvent) => {
      const { key } = event.detail;
      const input = createTextInput(key === 'title' ? 'Title' : 'Body');

      this.#wrapper.append(input);
      adapter.setInput(key, input);
    }) as EventListener);

    adapter.registerTextInputKey('title');
    adapter.registerTextInputKey('body');
  }

  /**
   * Returns the block element
   */
  public render(): HTMLElement {
    return this.#wrapper;
  }
}

/**
 * Delimiter-like tool without text inputs
 */
export class TestDelimiter implements BlockTool {
  public static type = ToolType.Block as const;

  public static name = 'testDelimiter';

  public static readonly options = {
    toolbox: {
      title: 'Test delimiter',
      icon: '<svg></svg>',
    },
  };

  /**
   * @param options - tool constructor options
   */
  constructor({ api }: BlockToolConstructorOptions) {
    exposeApi(api);
  }

  /**
   * Returns the block element
   */
  public render(): HTMLElement {
    const element = document.createElement('div');

    element.setAttribute('role', 'separator');
    element.contentEditable = 'false';
    element.textContent = '***';

    return element;
  }
}
