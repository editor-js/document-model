import type { DataKey } from '@editorjs/model-types';

/**
 * Error is thrown on attempt to add data inside of a value or a text, or to an array at a key which isn't a position
 */
export class InvalidParentError extends Error {
  /**
   * InvalidParentError constructor
   * @param key - data key to add
   * @param parentKey - key of the node which can't hold other nodes
   */
  constructor(key: DataKey, parentKey: DataKey) {
    super(`BlockNode: can't add data with key "${key}", because "${parentKey}" can't hold it`);
  }
}
