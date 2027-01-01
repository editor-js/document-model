import type { Nominal } from './Nominal.js';

/** Key used for block data properties */
export type DataKey = Nominal<string | number, 'DataKey'>;

/**
 * Function returns a value with the nominal DataKey type.
 * Positions in arrays are written as segments of the dot notation: `items.0.content`
 * @param key - keypath of the data in the block
 * @throws {Error} if the key contains brackets: keypaths are only split by dots, so `items[0]` would be a separate key next to `items`
 */
export function createDataKey(key: string | number): DataKey {
  if (typeof key === 'string' && /[[\]]/.test(key)) {
    const suggestion = key.replace(/\[([^\]]*)\]/g, '.$1').replace(/^\./, '');

    throw new Error(`Data key "${key}" contains brackets, use dot notation instead: "${suggestion}"`);
  }

  return key as DataKey;
}
