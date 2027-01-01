import { BatchedOperation } from '../../src/BatchedOperation.js';
import type { Operation } from '../../src/Operation.js';
import type { UndoRedoManager } from '../../src/UndoRedoManager.js';

/**
 * Undoes or redoes a step without applying it to a document
 * @param manager - manager to take the step from
 * @param action - undo or redo
 * @returns operation the manager has passed to apply, a batch if there are several, or undefined if there is no step
 */
export function takeStep(manager: UndoRedoManager, action: 'undo' | 'redo'): Operation | undefined {
  const operations: Operation[] = [];

  manager[action](operation => operations.push(operation));

  if (operations.length <= 1) {
    return operations[0];
  }

  const batch = new BatchedOperation(operations[0]);

  operations.slice(1).forEach(operation => batch.add(operation));

  return batch;
}
