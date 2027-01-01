import { createDataKey, NODE_TYPE_HIDDEN_PROP } from '@editorjs/model-types';

/**
 * Checks every key of serialized block data
 * @param data - block data, or a part of it
 * @throws {Error} if some key isn't valid
 */
export function validateDataKeys(data: unknown): void {
  if (typeof data !== 'object' || data === null || NODE_TYPE_HIDDEN_PROP in data) {
    return;
  }

  Object.entries(data).forEach(([key, value]) => {
    createDataKey(key);
    validateDataKeys(value);
  });
}
