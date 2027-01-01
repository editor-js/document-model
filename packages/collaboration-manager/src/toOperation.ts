import type { BlockNodeDataSerializedValue, ModelEvents } from '@editorjs/sdk';
import {
  BlockAddedEvent,
  BlockRemovedEvent,
  DataNodeAddedEvent,
  DataNodeRemovedEvent,
  PluginDataModifiedEvent,
  TextAddedEvent,
  TextFormattedEvent,
  TextRemovedEvent,
  TextUnformattedEvent,
  ValueModifiedEvent
} from '@editorjs/sdk';
import { Operation, OperationType } from './Operation.js';

/**
 * Returns payload of an operation on a data node, toModelData() turns it back
 * @param data - serialized data node
 */
function wrapDataNode(data: BlockNodeDataSerializedValue): BlockNodeDataSerializedValue[] {
  /**
   * JSON would turn `[undefined]` into `[null]`
   */
  return data === undefined ? [] : [data];
}

/**
 * Returns the operation which makes the change a model event is about, or null if the event isn't supported
 * @param event - model event
 */
export function toOperation(event: ModelEvents): Operation | null {
  /**
   * @todo add all model events
   */
  switch (true) {
    case (event instanceof TextAddedEvent):
      return new Operation(OperationType.Insert, event.detail.index, {
        payload: event.detail.data,
      }, event.detail.userId);
    case (event instanceof TextRemovedEvent):
      return new Operation(OperationType.Delete, event.detail.index, {
        payload: event.detail.data,
      }, event.detail.userId);
    case (event instanceof TextFormattedEvent):
      return new Operation(OperationType.Modify, event.detail.index, {
        payload: event.detail.data,
        prevPayload: null,
      }, event.detail.userId);
    case (event instanceof TextUnformattedEvent):
      return new Operation(OperationType.Modify, event.detail.index, {
        prevPayload: event.detail.data,
        payload: null,
      }, event.detail.userId);
    case (event instanceof BlockAddedEvent):
      return new Operation(OperationType.Insert, event.detail.index, {
        payload: [event.detail.data],
      }, event.detail.userId);
    case (event instanceof BlockRemovedEvent):
      return new Operation(OperationType.Delete, event.detail.index, {
        payload: [event.detail.data],
      }, event.detail.userId);
    case (event instanceof DataNodeAddedEvent):
      return new Operation(OperationType.Insert, event.detail.index, {
        payload: wrapDataNode(event.detail.data),
      }, event.detail.userId);
    case (event instanceof DataNodeRemovedEvent):
      return new Operation(OperationType.Delete, event.detail.index, {
        payload: wrapDataNode(event.detail.data),
      }, event.detail.userId);
    case (event instanceof ValueModifiedEvent):
    case (event instanceof PluginDataModifiedEvent):
      return new Operation(OperationType.Modify, event.detail.index, {
        payload: event.detail.data.value,
        prevPayload: event.detail.data.previous,
      }, event.detail.userId);
    // Stryker disable next-line ConditionalExpression
    default:
      // Stryker disable next-line StringLiteral
      console.error('Unknown event type', event);

      return null;
  }
}
