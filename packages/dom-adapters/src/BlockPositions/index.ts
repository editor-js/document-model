import { BlockAddedEvent, BlockRemovedEvent, createBlockId } from '@editorjs/sdk';
import type { BlockId, EditorAPI, ModelEvents } from '@editorjs/sdk';
import { inject, injectable } from 'inversify';
import { TOKENS } from '../tokens.js';

/**
 * Resolves block indexes of model events to block ids.
 *
 * When a model listener makes several changes, their events are queued and delivered after all of them have been applied.
 * An index in such an event is a position in the document as it was right after that change, so the current model may
 * have another block there. Block ids are kept here in the order the delivered events describe.
 */
@injectable()
export class BlockPositions {
  /**
   * Ids of the blocks, as of the last delivered event
   */
  #ids: BlockId[] = [];

  /**
   * Stops listening to the model
   */
  readonly #unsubscribe: () => void;

  /**
   * Should be created before any other listener that resolves indexes, so it handles each event first
   * @param api - Editor's API
   */
  constructor(@inject(TOKENS.EditorAPI) api: EditorAPI) {
    for (let id = api.blocks.getIdByIndex(0); id !== undefined; id = api.blocks.getIdByIndex(this.#ids.length)) {
      this.#ids.push(id);
    }

    this.#unsubscribe = api.document.onUpdate((event: ModelEvents) => this.#handleModelUpdate(event));
  }

  /**
   * Returns id of the block at the index, as of the event being handled
   * @param blockIndex - index from a model event
   */
  public getId(blockIndex: number): BlockId | undefined {
    return this.#ids[blockIndex];
  }

  /**
   * Stops following the model
   */
  public destroy(): void {
    this.#unsubscribe();
  }

  /**
   * Applies added and removed blocks to the list
   * @param event - model event
   */
  #handleModelUpdate(event: ModelEvents): void {
    if (event instanceof BlockAddedEvent) {
      this.#ids.splice(event.detail.index.blockIndex, 0, createBlockId(event.detail.data.id));
    } else if (event instanceof BlockRemovedEvent) {
      this.#ids.splice(event.detail.index.blockIndex, 1);
    }
  }
}
