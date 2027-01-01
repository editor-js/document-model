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
 * Data of the three-input tool
 */
type ThreeInputsData = BlockToolData<Record<'one' | 'two' | 'three', TextNodeSerialized>>;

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
 * Forwarded keydown as recorded by {@link recordKeydowns}
 */
export interface ForwardedKeydown {
  /** Value of the native event's `key` */
  key: string;
  /** Data key of the input holding the start of the selection */
  dataKey: string;
  /** Selection offsets in that input */
  range: readonly [number, number];
  /** Data keys of every input the selection touches */
  inputs: string[];
}

/**
 * Listens to `editorjs:keydown` on a block's wrapper. Records every event in `window.forwardedKeydowns`
 * and cancels those whose key is in `window.claimedKeys`
 * @param wrapper - block element
 */
function recordKeydowns(wrapper: HTMLElement): void {
  const page = window as unknown as {
    /** Keydowns the tool received */
    forwardedKeydowns?: ForwardedKeydown[];
    /** Keys the tool handles */
    claimedKeys?: string[];
  };

  wrapper.addEventListener('editorjs:keydown', (event) => {
    const { nativeEvent, key, range, inputs } = event.detail;

    page.forwardedKeydowns = [...page.forwardedKeydowns ?? [], {
      key: nativeEvent.key,
      dataKey: key as string,
      range,
      inputs: inputs.map(input => input.key as string),
    }];

    if (page.claimedKeys?.includes(nativeEvent.key) === true) {
      event.preventDefault();
    }
  });
}

/**
 * Header-like tool that listens to `editorjs:keydown` on its wrapper. See {@link recordKeydowns}
 */
export class TestKeydown extends TestHeader {
  public static override name = 'testKeydown';

  /**
   * Returns the block element
   */
  public override render(): HTMLElement {
    const wrapper = super.render();

    recordKeydowns(wrapper);

    return wrapper;
  }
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
 * List-like tool with three text inputs that listens to `editorjs:keydown` on its wrapper. See {@link recordKeydowns}
 */
export class TestThreeInputs implements BlockTool {
  public static type = ToolType.Block as const;

  public static name = 'testThreeInputs';

  public static readonly options = {
    toolbox: {
      title: 'Test three inputs',
      icon: '<svg></svg>',
    },
  };

  #wrapper = document.createElement('div');

  /**
   * @param options - tool constructor options
   */
  constructor({ adapter, api }: BlockToolConstructorOptions<ThreeInputsData, object, DOMBlockToolAdapter>) {
    exposeApi(api);
    recordKeydowns(this.#wrapper);

    adapter.addEventListener('adapter:updated', ((event: KeyAddedEvent) => {
      const { key } = event.detail;
      const input = createTextInput(key);

      this.#wrapper.append(input);
      adapter.setInput(key, input);
    }) as EventListener);

    adapter.registerTextInputKey('one');
    adapter.registerTextInputKey('two');
    adapter.registerTextInputKey('three');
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

/**
 * Block without text inputs that renders a plain button. It is not under `contenteditable="false"`,
 * so the button inherits `isContentEditable` from the blocks holder
 */
export class TestButton implements BlockTool {
  public static type = ToolType.Block as const;

  public static name = 'testButton';

  public static readonly options = {
    toolbox: {
      title: 'Test button',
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
   * Returns the block element. The button counts its activations in `data-clicks`
   */
  public render(): HTMLElement {
    const wrapper = document.createElement('div');
    const button = document.createElement('button');
    let clicks = 0;

    button.type = 'button';
    button.textContent = 'Fixture action';
    button.dataset.clicks = '0';
    button.addEventListener('click', () => {
      clicks++;
      button.dataset.clicks = String(clicks);
    });

    wrapper.append(button);

    return wrapper;
  }
}
