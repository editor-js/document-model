import { type BlockNodeDataSerializedValue, DataIndex } from '@editorjs/sdk';
import type { InsertOrDeleteOperationData, Operation } from './Operation.js';

/**
 * Returns data of an Insert or Delete operation in the form the model accepts: text, blocks or a data node.
 *
 * Operations on data nodes keep the node in an array of one element, as block operations do. The array is empty if the node holds `undefined`,
 * because JSON would turn `[undefined]` into `[null]`
 * @param operation - Insert or Delete operation
 */
export function toModelData(operation: Operation): BlockNodeDataSerializedValue {
  const { payload } = operation.data as InsertOrDeleteOperationData;

  if (operation.index instanceof DataIndex) {
    return payload[0];
  }

  return payload;
}
