/* eslint-disable jsdoc/require-jsdoc,@typescript-eslint/no-magic-numbers */

import { describe, expect, it } from '@jest/globals';
import type {
  BlockToolConstructor,
  BlockToolData,
  /*
   * Everything below is asserted absent: under `ts-jest` a stale `@ts-expect-error` is
   * itself a diagnostic, so each directive fails this suite while its name still exists.
   * Only tool-kind names are enumerated — the model layer keeps its own per-block data
   * vocabulary, renamed separately by `plugin-block-data`.
   */
  // @ts-expect-error -- the `BlockTune` contract went with the tune tool kind
  BlockTune,
  // @ts-expect-error -- the `BlockTuneConstructor` contract went with the tune tool kind
  BlockTuneConstructor,
  // @ts-expect-error -- the `BlockTuneConstructorOptions` contract went with the tune tool kind
  BlockTuneConstructorOptions,
  // @ts-expect-error -- the `BlockTuneOptions` contract went with the tune tool kind
  BlockTuneOptions,
  // @ts-expect-error -- the `BlockTuneData` contract went with the tune tool kind
  BlockTuneData
} from '../../entities/index.js';
import { BlockToolOptionKey, ToolType } from '../../entities/index.js';
import type { ToolOptions } from './BaseToolFacade.js';
import { UserToolOptions } from './BaseToolFacade.js';
import { BlockToolFacade } from './BlockToolFacade.js';
// @ts-expect-error -- the `BlockTuneFacade` class went with the tune tool kind
import type { BlockTuneFacade } from './index.js';
import type { BaseToolFacade } from './BaseToolFacade.js';
import type { InlineFragment } from '@editorjs/model-types';
import { BlockChildType, NODE_TYPE_HIDDEN_PROP } from '@editorjs/model-types';
import type { EditorAPI } from '../../api';

const emptyApi = {} as EditorAPI;

/**
 * Wraps an already-declared tool class in a facade, so a test can keep a reference
 * to the class itself (e.g. to assert its static `options` were not mutated).
 * @param constructable - tool class to wrap
 * @param useToolOptions - second argument of `use(Tool, options)`
 * @param facadeOpts - `isDefault` / `defaultPlaceholder` for the facade constructor
 */
function facadeFor(
  constructable: unknown,
  useToolOptions: ToolOptions,
  facadeOpts: {
    isDefault?: boolean;
    defaultPlaceholder?: string | false;
  } = {}
): BlockToolFacade {
  return new BlockToolFacade({
    api: emptyApi,
    constructable: constructable as BlockToolConstructor,
    defaultPlaceholder: facadeOpts.defaultPlaceholder,
    isDefault: facadeOpts.isDefault ?? false,
    name: 'test-tool',
    useToolOptions,
  });
}

/**
 * Block tool facade with only fields needed to exercise BaseToolFacade getters.
 * @param staticOptions - optional object set on the mock class as static `options`
 * @param useToolOptions - second argument of `use(Tool, options)`
 * @param facadeOpts - `isDefault` / `defaultPlaceholder` for the facade constructor
 */
function createBlockFacade(
  staticOptions: unknown,
  useToolOptions: ToolOptions,
  facadeOpts: {
    isDefault?: boolean;
    defaultPlaceholder?: string | false;
  } = {}
): BlockToolFacade {
  class MockBlockTool {
    public static type = ToolType.Block;
  }

  if (staticOptions !== undefined) {
    Object.defineProperty(MockBlockTool, 'options', {
      value: staticOptions,
      writable: true,
      configurable: true,
    });
  }

  return facadeFor(MockBlockTool, useToolOptions, facadeOpts);
}

interface LevelsConfig {
  levels?: number[];
  defaultLevel?: number;
}

declare module '../../index.js' {
  interface ToolPluginOptionsMap {
    /**
     * Options addressed to a fake plugin
     */
    facadeProbe: {
      /**
       * Arbitrary option
       */
      shortcut?: string;
      /**
       * Second option, used to check a slice is replaced rather than deep-merged
       */
      scope?: string;
    };

    /**
     * Options addressed to a second fake plugin, used for the disjoint-ids case
     */
    facadeOther: {
      /**
       * Arbitrary option
       */
      enabled: boolean;
    };
  }
}

describe('BaseToolFacade (via BlockToolFacade)', () => {
  describe('pluginOptions', () => {
    it('should return the slice a tool declares for the requested plugin', () => {
      const facade = createBlockFacade(
        { plugins: { facadeProbe: { shortcut: 'CMD+B' } } },
        {} as ToolOptions
      );

      expect(facade.pluginOptions('facadeProbe')).toEqual({ shortcut: 'CMD+B' });
    });

    it('should return undefined when the tool declares nothing for the plugin', () => {
      const facade = createBlockFacade(
        { plugins: { facadeOther: { enabled: true } } },
        {} as ToolOptions
      );

      expect(facade.pluginOptions('facadeProbe')).toBeUndefined();
    });

    it('should return undefined when the tool declares no plugins key at all', () => {
      const facade = createBlockFacade({}, {} as ToolOptions);

      expect(facade.pluginOptions('facadeProbe')).toBeUndefined();
    });

    it('should let use() options win over static options for the same plugin', () => {
      const facade = createBlockFacade(
        { plugins: { facadeProbe: { shortcut: 'CMD+B' } } },
        { plugins: { facadeProbe: { shortcut: 'CMD+SHIFT+B' } } } as ToolOptions
      );

      expect(facade.pluginOptions('facadeProbe')).toEqual({ shortcut: 'CMD+SHIFT+B' });
    });

    it('should replace the whole slice rather than deep-merging it', () => {
      const facade = createBlockFacade(
        {
          plugins: {
            facadeProbe: {
              shortcut: 'CMD+B',
              scope: 'inline',
            },
          },
        },
        { plugins: { facadeProbe: { shortcut: 'CMD+SHIFT+B' } } } as ToolOptions
      );

      expect(facade.pluginOptions('facadeProbe')).toEqual({ shortcut: 'CMD+SHIFT+B' });
    });

    it('should preserve plugin ids present in only one of the two sources', () => {
      const facade = createBlockFacade(
        { plugins: { facadeProbe: { shortcut: 'CMD+B' } } },
        { plugins: { facadeOther: { enabled: true } } } as ToolOptions
      );

      expect(facade.pluginOptions('facadeProbe')).toEqual({ shortcut: 'CMD+B' });
      expect(facade.pluginOptions('facadeOther')).toEqual({ enabled: true });
    });
  });

  describe('options getter', () => {
    it('merges static options with use() options, later keys win', () => {
      class BlockToolWithStaticOptions {
        public static type = ToolType.Block;
        public static readonly options = {
          shortcut: 'CMD+STATIC',
          onlyStatic: true,
          overlap: 'from-class',
        };
      }

      const facade = new BlockToolFacade({
        api: emptyApi,
        constructable: BlockToolWithStaticOptions as unknown as BlockToolConstructor,
        isDefault: false,
        name: 'b',
        useToolOptions: {
          shortcut: 'CMD+USE',
          onlyUse: 2,
          overlap: 'from-use',
        } as ToolOptions,
      });

      expect(facade.options).toEqual({
        shortcut: 'CMD+USE',
        onlyStatic: true,
        onlyUse: 2,
        overlap: 'from-use',
      });
    });

    it('should merge the plugins key per plugin id rather than replacing it wholesale', () => {
      const facade = createBlockFacade(
        { plugins: { facadeProbe: { shortcut: 'CMD+B' } } },
        { plugins: { facadeOther: { enabled: true } } } as ToolOptions
      );

      expect(facade.options.plugins).toEqual({
        facadeProbe: { shortcut: 'CMD+B' },
        facadeOther: { enabled: true },
      });
    });

    it('uses only use() options when the tool class has no static options', () => {
      const facade = createBlockFacade(undefined, {
        foo: 'bar',
      } as ToolOptions);

      expect(facade.options).toEqual({
        foo: 'bar',
      });
    });
  });

  describe('config getter', () => {
    it('merges static options().config with use(Tool, options).config, later keys win', () => {
      const facade = createBlockFacade(
        {
          config: {
            a: 1,
            shared: 'class',
          },
        },
        {
          [UserToolOptions.Config]: {
            b: 2,
            shared: 'use',
          },
        } as ToolOptions
      );

      expect(facade.config).toEqual({
        a: 1,
        b: 2,
        shared: 'use',
      });
    });

    it('fills placeholder from editor config when tool is default and config has no placeholder', () => {
      const facade = createBlockFacade(
        {
          config: {
            title: 'Paragraph',
          },
        },
        {} as ToolOptions,
        {
          isDefault: true,
          defaultPlaceholder: 'Start writing...',
        }
      );

      expect(facade.config).toEqual({
        title: 'Paragraph',
        placeholder: 'Start writing...',
      });
    });

    it('does not override user config placeholder with editor default', () => {
      const facade = createBlockFacade(
        {},
        {
          [UserToolOptions.Config]: {
            placeholder: 'User hint',
          },
        } as ToolOptions,
        {
          isDefault: true,
          defaultPlaceholder: 'Editor default',
        }
      );

      expect(facade.config).toEqual({
        placeholder: 'User hint',
      });
    });

    it('does not inject placeholder when the tool is not the default block', () => {
      const facade = createBlockFacade({}, {} as ToolOptions, {
        isDefault: false,
        defaultPlaceholder: 'Ignored',
      });

      expect(facade.config).toEqual({});
    });
  });

  describe('options factory', () => {
    it('should call the options factory once with the config passed at use() time', () => {
      const seen: LevelsConfig[] = [];
      const factory = (config: LevelsConfig): Record<string, unknown> => {
        seen.push(config);

        return { config };
      };

      createBlockFacade(factory, {
        [UserToolOptions.Config]: { levels: [1, 3] },
      } as ToolOptions);

      expect(seen).toEqual([{ levels: [1, 3] }]);
    });

    it('should not call the options factory again when option getters are read repeatedly', () => {
      let callCount = 0;
      const factory = (): Record<string, unknown> => {
        callCount += 1;

        return { config: { levels: [1] } };
      };

      const facade = createBlockFacade(factory, {} as ToolOptions);

      void facade.options;
      void facade.config;
      void facade.options;

      expect(callCount).toBe(1);
    });

    it('should leave the tool class options untouched after resolving the factory', () => {
      const factory = (config: LevelsConfig): Record<string, unknown> => ({
        config: { levels: config.levels ?? [1] },
      });

      class ToolWithFactoryOptions {
        public static type = ToolType.Block;
        public static options = factory;
      }

      facadeFor(ToolWithFactoryOptions, {
        [UserToolOptions.Config]: { levels: [2] },
      } as ToolOptions);

      expect(ToolWithFactoryOptions.options).toBe(factory);
    });

    it('should resolve options independently for two facades wrapping the same tool class with different configs', () => {
      class SharedTool {
        public static type = ToolType.Block;
        public static options = (config: LevelsConfig): Record<string, unknown> => {
          const levels = config.levels ?? [1];

          return { config: { defaultLevel: levels[levels.length - 1] } };
        };
      }

      const first = facadeFor(SharedTool, {
        [UserToolOptions.Config]: { levels: [1] },
      } as ToolOptions);
      const second = facadeFor(SharedTool, {
        [UserToolOptions.Config]: { levels: [2, 3] },
      } as ToolOptions);

      expect(first.config).toEqual({
        levels: [1],
        defaultLevel: 1,
      });
      expect(second.config).toEqual({
        levels: [2, 3],
        defaultLevel: 3,
      });
    });

    it('should merge factory-returned config defaults with the use()-time config', () => {
      const facade = createBlockFacade(
        (config: LevelsConfig): Record<string, unknown> => ({
          config: {
            levels: config.levels ?? [1, 2, 3],
            defaultLevel: config.defaultLevel ?? 2,
          },
        }),
        {
          [UserToolOptions.Config]: { levels: [4] },
        } as ToolOptions
      );

      expect(facade.config).toEqual({
        levels: [4],
        defaultLevel: 2,
      });
    });
  });

  describe('exportTextContent', () => {
    it('throws when the tool has no conversionConfig.export', () => {
      const facade = createBlockFacade({}, {} as ToolOptions);

      expect(() => facade.exportTextContent({})).toThrow(
        /does not have export configuration/
      );
    });

    it('calls the export function when conversionConfig.export is a function', () => {
      const exportFn = (data: BlockToolData): string => (data.text as { value: string }).value;
      const facade = createBlockFacade(
        { [BlockToolOptionKey.ConversionConfig]: { export: exportFn } },
        {} as ToolOptions
      );

      const result = facade.exportTextContent({ text: { value: 'hello' } });

      expect(result).toBe('hello');
    });

    it('reads a top-level string key from data', () => {
      const facade = createBlockFacade(
        { [BlockToolOptionKey.ConversionConfig]: { export: 'text' } },
        {} as ToolOptions
      );

      const result = facade.exportTextContent({
        text: {
          value: 'hello',
          fragments: [],
          [NODE_TYPE_HIDDEN_PROP]: BlockChildType.Text,
        },
      });

      expect(result).toBe('hello');
    });

    it('reads a dot-notation keypath from data', () => {
      const facade = createBlockFacade(
        { [BlockToolOptionKey.ConversionConfig]: { export: 'items.0.text' } },
        {} as ToolOptions
      );

      const result = facade.exportTextContent({
        items: [
          {
            text: {
              value: 'hello',
              fragments: [],
              [NODE_TYPE_HIDDEN_PROP]: BlockChildType.Text,
            },
          },
        ],
      });

      expect(result).toBe('hello');
    });
  });

  describe('importTextContent', () => {
    it('throws when the tool has no conversionConfig.import', () => {
      const facade = createBlockFacade({}, {} as ToolOptions);

      expect(() => facade.importTextContent('hello', [])).toThrow(
        /does not have import configuration/
      );
    });

    it('calls the import function when conversionConfig.import is a function', () => {
      const importFn = (text: string): BlockToolData => ({ text: { value: text } });
      const facade = createBlockFacade(
        { [BlockToolOptionKey.ConversionConfig]: { import: importFn } },
        {} as ToolOptions
      );

      const result = facade.importTextContent('hello', []);

      expect(result).toEqual({ text: { value: 'hello' } });
    });

    it('creates a top-level key when conversionConfig.import is a simple string', () => {
      const facade = createBlockFacade(
        { [BlockToolOptionKey.ConversionConfig]: { import: 'text' } },
        {} as ToolOptions
      );
      const fragments = [{
        tool: 'bold',
        range: [0, 5],
      }] as InlineFragment[];

      const result = facade.importTextContent('hello', fragments);

      expect(result).toEqual({
        text: {
          value: 'hello',
          fragments,
          [NODE_TYPE_HIDDEN_PROP]: BlockChildType.Text,
        },
      });
    });

    it('creates nested structure when conversionConfig.import is a dot-notation key', () => {
      const facade = createBlockFacade(
        { [BlockToolOptionKey.ConversionConfig]: { import: 'items.0.text' } },
        {} as ToolOptions
      );
      const fragments = [{
        tool: 'bold',
        range: [0, 5],
      }] as InlineFragment[];

      const result = facade.importTextContent('hello', fragments);

      expect(result).toEqual({
        items: [
          {
            text: {
              value: 'hello',
              fragments,
              [NODE_TYPE_HIDDEN_PROP]: BlockChildType.Text,
            },
          },
        ],
      });
    });
  });
});

describe('Tune tool kind removal', () => {
  it('should no longer export the tune tool contracts', () => {
    /**
     * References the absent names so the import directives above are the assertion,
     * rather than unused imports the linter would strip.
     */
    type ToolContracts = {
      tune: BlockTune;
      constructor: BlockTuneConstructor;
      constructorOptions: BlockTuneConstructorOptions;
      options: BlockTuneOptions;
      data: BlockTuneData;
      facade: BlockTuneFacade;
    };

    const probe: ToolContracts | undefined = undefined;

    expect(probe).toBeUndefined();
  });

  it('should no longer define a Tune member on ToolType', () => {
    // @ts-expect-error -- `Tune` was removed from the ToolType enum
    expect(ToolType.Tune).toBeUndefined();
  });

  it('should no longer define a Tunes member on BlockToolOptionKey', () => {
    /*
     * `BlockToolOptions['tunes']` itself cannot be asserted: the interface carries an
     * open `[key: string]: unknown` index signature for tool-author options, so every
     * key resolves. The enum member is the removable surface.
     */
    // @ts-expect-error -- `Tunes` was removed from the BlockToolOptionKey enum
    expect(BlockToolOptionKey.Tunes).toBeUndefined();
  });

  it('should no longer define an EnabledBlockTunes member on UserToolOptions', () => {
    // @ts-expect-error -- `EnabledBlockTunes` was removed from the UserToolOptions enum
    expect(UserToolOptions.EnabledBlockTunes).toBeUndefined();
  });

  it('should no longer expose tune members on the facades', () => {
    type FacadeMembers = {
      // @ts-expect-error -- `isTune()` went with the tune tool kind
      isTune: BaseToolFacade['isTune'];
      // @ts-expect-error -- `enabledBlockTunes` went with the tune tool option
      enabledBlockTunes: BlockToolFacade['enabledBlockTunes'];
      // @ts-expect-error -- the per-tool `tunes` collection went with the tune tool kind
      tunes: BlockToolFacade['tunes'];
    };

    const probe: FacadeMembers | undefined = undefined;

    expect(probe).toBeUndefined();
  });
});
