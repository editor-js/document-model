import 'reflect-metadata';
import { inject, injectable } from 'inversify';
import { EditorJSModel } from '@editorjs/model';
import {
  type BlockId,
  BlockIndexOrId,
  BlockToolOptionKey,
  type CoreConfigValidated,
  createDataKey,
  type DataKey,
  type FormattedTextSerialized,
  Index,
  type InlineFragment,
  type InlineToolName,
  type MergeResult,
  TextIndex,
  type TextNodeSerialized
} from '@editorjs/sdk';
import { TOKENS } from '../tokens.js';
import ToolsManager from '../tools/ToolsManager.js';

/**
 * A segment of a text index
 */
type TextSegment = TextIndex['segments'][number];

/**
 * What to merge: a block into the one before it, or a text range across blocks
 */
export type MergeTarget = MergeBlockTarget | MergeRangeTarget;

/**
 * Merge a block into the one before it
 */
interface MergeBlockTarget {
  /** Block to merge */
  block: BlockIndexOrId;
}

/**
 * Remove a text range across blocks and join its edges
 */
interface MergeRangeTarget {
  /** Range starting in one block and ending in a later one */
  index: TextIndex;
}

/**
 * Outcome of a merge: the junction, plus what the merge changed, to keep the caret
 */
interface MergeOutcome {
  /** Where the merged content starts */
  junction: MergeResult;
  /** Id of the start block (the one the range starts in) */
  startBlock: BlockId;
  /** Id of the end block (the one the range ends in) */
  endBlock: BlockId;
  /** Ids of the blocks that were removed */
  removed: BlockId[];
  /** Text keys of the start block before the merge, in model order */
  startBlockKeys: string[];
  /** Key of the start block's input the range starts in */
  startKey: string;
  /** Offset in that input where the range starts */
  startOffset: number;
}

/**
 * Positions and ranges of a removal, before block ids are resolved
 */
interface RangeRemovalDraft {
  /** Index of the start block */
  startBlockIndex: number;
  /** Index of the end block, the same as the start block's for a range within one block */
  endBlockIndex: number;
  /** Key of the start block's input the range starts in */
  startKey: string;
  /** Offset in that input where the range starts */
  startOffset: number;
  /** Key of the end block's input the range ends in */
  endKey: string;
  /** Ranges to remove from the start block */
  startBlockRanges: InputRange[];
  /** Ranges to remove from the end block. Empty for a range within one block */
  endBlockRanges: InputRange[];
}

/**
 * A validated range removal, ready to be applied
 */
interface RangeRemoval extends RangeRemovalDraft {
  /** Id of the start block */
  startBlock: BlockId;
  /** Id of the end block */
  endBlock: BlockId;
  /** Ids of the blocks strictly between, in document order */
  blocksBetween: BlockId[];
}

/**
 * A validated merge, ready to be applied: a range removal, plus what joining its edge blocks needs
 */
interface MergePlan extends RangeRemoval {
  /** Text keys of the start block, in model order */
  startBlockKeys: string[];
  /** Whether the start block had text inputs, all empty, before the merge */
  startBlockWasEmpty: boolean;
  /** Tool of the end block */
  endBlockTool: NonNullable<ReturnType<ToolsManager['blockTools']['get']>>;
}

/**
 * One input touched by a range
 */
interface InputRange {
  /** Data key of the text input */
  key: string;
  /** Range in the input */
  range: [number, number];
}

/**
 * A caret segment with its block recorded by id, so it survives block removals
 */
interface CaretSegmentSnapshot extends Omit<TextSegment, 'blockIndex'> {
  /** Id of the block the segment is in */
  blockId: BlockId;
}

/**
 * Tells where a recorded caret segment is after a change: its new text range,
 * or undefined when its content was removed or moved to another block
 */
type CaretSegmentMapper = (segment: CaretSegmentSnapshot) => TextSegment['textRange'] | undefined;

/**
 * BlockMerger joins blocks: it merges a block into the one before it, or removes a text range across blocks
 * and joins its edges. It can also remove a range without joining them. Either way it keeps the caret of the user
 * who made the change.
 *
 * It depends only on the model and the tools, like BlocksManager, so it adds no Adapter dependency.
 */
@injectable()
export class BlockMerger {
  /**
   * Editor's Document Model instance
   */
  #model: EditorJSModel;

  /**
   * Tools manager instance to get block tools
   */
  #toolsManager: ToolsManager;

  /**
   * Editor's validated user configuration
   */
  #config: CoreConfigValidated;

  /**
   * BlockMerger constructor
   * All parameters are injected through the IoC container
   * @param model - Editor's Document Model instance
   * @param toolsManager - Tools manager instance
   * @param config - Editor validated configuration
   */
  constructor(
    model: EditorJSModel,
    toolsManager: ToolsManager,
    @inject(TOKENS.EditorConfig) config: CoreConfigValidated
  ) {
    this.#model = model;
    this.#toolsManager = toolsManager;
    this.#config = config;
  }

  /**
   * Merges a block into the block before it, or removes a text range across blocks and joins its edges.
   *
   * The start block keeps its id and tool, and the end block is converted into it: its content selected by
   * its tool's `conversionConfig.export` is appended at the junction, and it is removed. When the start block
   * was empty before the merge, it is removed instead and the end block is kept.
   *
   * Every argument is checked before the first change, so a rejected call leaves the document unchanged.
   * Only synchronous model operations are used, so every event is dispatched before this returns
   * (unless it is called while the model is dispatching an event).
   *
   * The caret of `userId` is kept where it was, unless it was inside the joined blocks; then it is moved to the junction.
   * @param target - `{ block }` to merge into the previous block, or `{ index }` for a range across blocks
   * @param [userId] - user id to attribute the change to
   * @returns where the merged content starts
   */
  public merge(target: MergeTarget, userId: string | number = this.#config.userId): MergeResult {
    /**
     * The caret is recorded by block id before the first change: the merge may remove its block
     */
    const caret = this.#snapshotCaret(userId);
    const outcome = this.#mergeBlocks(target, userId);

    if (caret !== undefined) {
      this.#restoreCaret(userId, caret, this.#mapCaretAfterMerge(outcome), outcome.junction);
    }

    return outcome.junction;
  }

  /**
   * Removes the text inside a range and the blocks strictly between its edges, as `merge({ index })` does,
   * but leaves the edge blocks where they are: they are never joined or removed, even when they end up empty.
   * The range may also lie within one block.
   *
   * Every argument is checked before the first change, so a rejected call leaves the document unchanged.
   *
   * The caret of `userId` stays with the text around it, unless that text was removed; then it is moved to the range start.
   * @param index - text range to remove
   * @param [userId] - user id to attribute the change to
   */
  public removeRange(index: TextIndex, userId: string | number = this.#config.userId): void {
    const caret = this.#snapshotCaret(userId);
    const removal = this.#planRangeRemoval(index, 'remove the range');

    this.#removeRangeContent(removal, userId);

    if (caret !== undefined) {
      this.#restoreCaret(userId, caret, this.#mapCaretAfterRemoval(removal), {
        block: removal.startBlock,
        key: removal.startKey,
        offset: removal.startOffset,
      });
    }
  }

  /**
   * Applies a validated merge and reports what it changed
   * @param target - `{ block }` or `{ index }`
   * @param userId - user id to attribute the change to
   */
  #mergeBlocks(target: MergeTarget, userId: string | number): MergeOutcome {
    const plan = 'index' in target
      ? this.#planRangeMerge(target.index)
      : this.#planBlockMerge(target.block);

    const { startBlock, endBlock, blocksBetween, startBlockKeys, startKey, startOffset, startBlockWasEmpty } = plan;

    /**
     * 2-4. Range content
     */
    this.#removeRangeContent(plan, userId);

    /**
     * 5. An empty start block gives way
     */
    if (startBlockWasEmpty) {
      this.#model.removeBlock(userId, startBlock);

      return {
        junction: {
          block: endBlock,
          key: plan.endKey,
          offset: 0,
        },
        startBlock,
        endBlock,
        removed: [...blocksBetween, startBlock],
        startBlockKeys,
        startKey,
        startOffset,
      };
    }

    /**
     * 6. Convert the end block into the start block
     */
    const content = this.#getAbsorbedContent(endBlock, plan.endBlockTool);

    this.#appendTextContent(startBlock, startKey, startOffset, content, userId);
    this.#model.removeBlock(userId, endBlock);

    return {
      junction: {
        block: startBlock,
        key: startKey,
        offset: startOffset,
      },
      startBlock,
      endBlock,
      removed: [...blocksBetween, endBlock],
      startBlockKeys,
      startKey,
      startOffset,
    };
  }

  /**
   * Applies a validated range removal
   * @param removal - what to remove
   * @param userId - user id to attribute the change to
   */
  #removeRangeContent(removal: RangeRemoval, userId: string | number): void {
    for (const segment of removal.endBlockRanges) {
      this.#removeTextRange(removal.endBlock, segment, userId);
    }

    for (const id of removal.blocksBetween) {
      this.#model.removeBlock(userId, id);
    }

    for (const segment of removal.startBlockRanges) {
      this.#removeTextRange(removal.startBlock, segment, userId);
    }
  }

  /**
   * Validates `{ block }` and turns it into the empty range between the block and the one before it
   * @param blockIndexOrId - block to merge into the previous one
   */
  #planBlockMerge(blockIndexOrId: BlockIndexOrId): MergePlan {
    const endBlockIndex = this.#resolveExistingBlock(blockIndexOrId);

    if (endBlockIndex === 0) {
      throw new Error('Cannot merge the first block: there is no block before it');
    }

    const startBlockIndex = endBlockIndex - 1;
    const startBlockText = this.#model.getBlockTextContent(startBlockIndex);
    const endBlockText = this.#model.getBlockTextContent(endBlockIndex);
    const startBlockKeys = Object.keys(startBlockText);
    const endBlockKeys = Object.keys(endBlockText);

    if (startBlockKeys.length === 0) {
      throw new Error('Cannot merge: the previous block has no text inputs');
    }

    if (endBlockKeys.length === 0) {
      throw new Error('Cannot merge: the block has no text inputs');
    }

    const startKey = startBlockKeys[startBlockKeys.length - 1];
    const startOffset = startBlockText[startKey as DataKey].value.length;

    return this.#composeMergePlan(this.#resolveRemoval({
      startBlockIndex,
      endBlockIndex,
      startKey,
      startOffset,
      endKey: endBlockKeys[0],
      startBlockRanges: [],
      endBlockRanges: [],
    }));
  }

  /**
   * Validates `{ index }`, which has to end in a later block than it starts in
   * @param index - text index starting in one block and ending in a later one
   */
  #planRangeMerge(index: TextIndex): MergePlan {
    const removal = this.#planRangeRemoval(index, 'merge');

    if (removal.startBlockIndex === removal.endBlockIndex) {
      throw new Error('Cannot merge: the index starts and ends in the same block');
    }

    return this.#composeMergePlan(removal);
  }

  /**
   * Validates a text range and lists what has to be removed in each edge block. Makes no change to the document.
   * @param index - text index within one block or across several
   * @param action - what the range is for, to name it in error messages
   */
  #planRangeRemoval(index: TextIndex, action: string): RangeRemoval {
    if (!(index instanceof TextIndex)) {
      throw new Error(`Cannot ${action}: the index is not a text index`);
    }

    const segments = index.segments;
    const seen = new Set<string>();
    const contents = new Map<number, Record<DataKey, TextNodeSerialized>>();

    segments.forEach((segment, i) => {
      const { blockIndex, dataKey, textRange } = segment;

      if (blockIndex < 0 || blockIndex >= this.#model.length) {
        throw new Error(`Cannot ${action}: block ${String(blockIndex)} does not exist`);
      }

      if (i > 0 && blockIndex < segments[i - 1].blockIndex) {
        throw new Error(`Cannot ${action}: the index segments are not ordered by block`);
      }

      if (!contents.has(blockIndex)) {
        contents.set(blockIndex, this.#model.getBlockTextContent(blockIndex));
      }

      const input = contents.get(blockIndex)![dataKey];

      if (input === undefined) {
        throw new Error(`Cannot ${action}: "${String(dataKey)}" is not a text input of block ${blockIndex}`);
      }

      const id = `${blockIndex}:${String(dataKey)}`;

      if (seen.has(id)) {
        throw new Error(`Cannot ${action}: input "${String(dataKey)}" of block ${blockIndex} appears twice in the index`);
      }

      seen.add(id);

      const [start, end] = textRange;

      if (start < 0 || end < start || end > input.value.length) {
        throw new RangeError(
          `Cannot ${action}: range [${start}, ${end}] is outside input "${String(dataKey)}" with length ${input.value.length}`
        );
      }
    });

    const firstSegment = segments[0];
    const lastSegment = segments[segments.length - 1];

    const startBlockIndex = firstSegment.blockIndex;
    const endBlockIndex = lastSegment.blockIndex;
    const startKey = firstSegment.dataKey as string;
    const endKey = lastSegment.dataKey as string;
    const startOffset = firstSegment.textRange[0];

    const startBlockRanges: InputRange[] = [];
    const endBlockRanges: InputRange[] = [];

    /**
     * The range runs from its start to the end of the first input, and from the start of the last input to its end.
     * Other inputs of the edge blocks listed in between are emptied.
     */
    segments.forEach((segment) => {
      const { blockIndex, dataKey, textRange } = segment;
      const inputRange: InputRange = {
        key: dataKey as string,
        range: [
          segment === firstSegment ? textRange[0] : 0,
          segment === lastSegment ? textRange[1] : contents.get(blockIndex)![dataKey].value.length,
        ],
      };

      if (blockIndex === startBlockIndex) {
        startBlockRanges.push(inputRange);
      } else if (blockIndex === endBlockIndex) {
        endBlockRanges.push(inputRange);
      }
    });

    return this.#resolveRemoval({
      startBlockIndex,
      endBlockIndex,
      startKey,
      startOffset,
      endKey,
      startBlockRanges,
      endBlockRanges,
    });
  }

  /**
   * Resolves the ids of the blocks a removal touches, including the blocks between its edges
   * @param draft - positions and ranges of the removal
   */
  #resolveRemoval(draft: RangeRemovalDraft): RangeRemoval {
    const { startBlockIndex, endBlockIndex } = draft;
    const blocksBetween: BlockId[] = [];

    for (let i = startBlockIndex + 1; i < endBlockIndex; i++) {
      blocksBetween.push(this.#model.getBlockId(i)!);
    }

    return {
      ...draft,
      startBlock: this.#model.getBlockId(startBlockIndex)!,
      endBlock: this.#model.getBlockId(endBlockIndex)!,
      blocksBetween,
    };
  }

  /**
   * Completes a merge plan: checks the end block's tool and records whether the start block is empty.
   * Makes no change to the document.
   * @param removal - range to remove before joining its edge blocks
   */
  #composeMergePlan(removal: RangeRemoval): MergePlan {
    const { startBlockIndex, endBlockIndex } = removal;
    const startBlockText = this.#model.getBlockTextContent(startBlockIndex);
    const startBlockInputs = Object.values(startBlockText);
    /**
     * The start block always has a text input: both forms validate it
     */
    const startBlockWasEmpty = startBlockInputs.every(input => input.value === '');

    const endBlockToolName = this.#model.getBlockSerialized(endBlockIndex).name;
    const endBlockTool = this.#toolsManager.blockTools.get(endBlockToolName);

    if (endBlockTool === undefined) {
      throw new Error(`Cannot merge: tool "${endBlockToolName}" of the end block is not registered`);
    }

    return {
      ...removal,
      startBlockKeys: Object.keys(startBlockText),
      startBlockWasEmpty,
      endBlockTool,
    };
  }

  /**
   * Returns what the end block contributes to a merge, as decided by its tool's `conversionConfig.export`
   * @param block - id of the end block
   * @param tool - tool the end block is rendered with
   */
  #getAbsorbedContent(block: BlockId, tool: MergePlan['endBlockTool']): FormattedTextSerialized {
    const textContent = this.#model.getBlockTextContent(block);
    const exportConfig = tool.options[BlockToolOptionKey.ConversionConfig]?.export;

    if (typeof exportConfig === 'function') {
      return {
        value: tool.exportTextContent(this.#model.getBlockSerialized(block).data),
        fragments: [],
      };
    }

    /**
     * Without a conversion config, the first text input is used, read from the model directly:
     * exportTextContent throws for a tool without one
     */
    const key = exportConfig ?? Object.keys(textContent)[0];
    const input = textContent[key as DataKey] as TextNodeSerialized | undefined;

    if (input === undefined) {
      return {
        value: '',
        fragments: [],
      };
    }

    return {
      value: input.value,
      fragments: input.fragments,
    };
  }

  /**
   * Appends text with its fragments to a text input. The inserted text doesn't keep the formatting
   * of the text it is inserted next to: only the content's own fragments are applied to it.
   * @param block - block id or index
   * @param key - data key of the text input
   * @param offset - where to insert
   * @param content - text and fragments to insert
   * @param userId - user id to attribute the change to
   */
  #appendTextContent(block: BlockIndexOrId, key: string, offset: number, content: FormattedTextSerialized, userId: string | number): void {
    const { value, fragments } = content;

    if (value.length === 0) {
      return;
    }

    const dataKey = key as DataKey;
    const end = offset + value.length;

    this.#model.insertText(userId, block, dataKey, value, offset);

    /**
     * Inserted text takes the formats of the previous character: remove them from exactly the inserted range
     */
    const inherited = new Set<InlineToolName>(
      this.#model.getFragments(block, dataKey, offset, end).map(fragment => fragment.tool)
    );

    inherited.forEach((tool) => {
      this.#model.unformat(userId, block, dataKey, tool, offset, end);
    });

    fragments.forEach((fragment: InlineFragment) => {
      this.#model.format(
        userId,
        block,
        dataKey,
        fragment.tool,
        fragment.range[0] + offset,
        fragment.range[1] + offset,
        fragment.data
      );
    });
  }

  /**
   * Removes a range of a text input, doing nothing for an empty range
   * @param block - block id
   * @param segment - input and range to remove
   * @param userId - user id to attribute the change to
   */
  #removeTextRange(block: BlockId, segment: InputRange, userId: string | number): void {
    const [start, end] = segment.range;

    if (end > start) {
      this.#model.removeText(userId, block, segment.key as DataKey, start, end);
    }
  }

  /**
   * Resolves a block index or id, throwing when the block doesn't exist
   * @param blockIndexOrId - position of the block in the document, or its id
   */
  #resolveExistingBlock(blockIndexOrId: number | BlockId): number {
    const blockIndex = this.#model.resolveBlockIndex(blockIndexOrId as BlockIndexOrId);

    if (blockIndex < 0 || blockIndex >= this.#model.length) {
      throw new Error(`Block ${String(blockIndexOrId)} does not exist`);
    }

    return blockIndex;
  }

  /**
   * Records the text caret of a user with block ids in place of block indexes
   * @param userId - user whose caret to record
   * @returns the segments, or undefined if the user has no text caret
   */
  #snapshotCaret(userId: string | number): CaretSegmentSnapshot[] | undefined {
    const index = this.#model.getCaret(userId)?.index;

    if (!(index instanceof TextIndex)) {
      return undefined;
    }

    const segments: CaretSegmentSnapshot[] = [];

    for (const { blockIndex, ...segment } of index.segments) {
      const blockId = this.#model.getBlockId(blockIndex);

      if (blockId === undefined) {
        return undefined;
      }

      segments.push({
        ...segment,
        blockId,
      });
    }

    return segments;
  }

  /**
   * After a merge, a caret keeps its place in the blocks the merge did not change,
   * and in the start block up to the junction while that block survives
   * @param outcome - what the merge changed
   */
  #mapCaretAfterMerge(outcome: MergeOutcome): CaretSegmentMapper {
    const keyOrder = (key: string): number => outcome.startBlockKeys.indexOf(key);

    return ({ blockId, dataKey, textRange }) => {
      /**
       * An empty start block that gave way is among the removed ones
       */
      if (blockId === outcome.endBlock || outcome.removed.includes(blockId)) {
        return undefined;
      }

      if (blockId !== outcome.startBlock) {
        return textRange;
      }

      const key = dataKey as string;
      const isBeforeJunction = key === outcome.startKey
        ? textRange[1] <= outcome.startOffset
        : keyOrder(key) < keyOrder(outcome.startKey);

      return isBeforeJunction ? textRange : undefined;
    };
  }

  /**
   * After a range removal, a caret keeps its place in the text that is left, which moves back when
   * text before it in the same input was removed
   * @param removal - what was removed
   */
  #mapCaretAfterRemoval(removal: RangeRemoval): CaretSegmentMapper {
    const rangesByBlock = new Map([
      [removal.endBlock, removal.endBlockRanges],
      [removal.startBlock, removal.startBlockRanges],
    ]);

    return ({ blockId, dataKey, textRange }) => {
      if (removal.blocksBetween.includes(blockId)) {
        return undefined;
      }

      const removed = rangesByBlock.get(blockId)?.find(({ key }) => key === dataKey)?.range;

      if (removed === undefined) {
        return textRange;
      }

      const [start, end] = removed;
      const length = end - start;

      if (length === 0 || textRange[1] <= start) {
        return textRange;
      }

      return textRange[0] >= end ? [textRange[0] - length, textRange[1] - length] : undefined;
    };
  }

  /**
   * Re-sets a user's caret after a change: where its text is now, or at a fallback position when any part of it is gone
   * @param userId - user whose caret to re-set
   * @param segments - caret recorded before the change
   * @param mapSegment - tells where a segment is after the change
   * @param fallback - where to put a caret that can't be kept
   */
  #restoreCaret(userId: string | number, segments: CaretSegmentSnapshot[], mapSegment: CaretSegmentMapper, fallback: MergeResult): void {
    const caret = this.#model.getCaret(userId);

    if (caret === undefined) {
      return;
    }

    const kept: TextSegment[] = [];

    for (const segment of segments) {
      const textRange = mapSegment(segment);

      if (textRange === undefined) {
        caret.update(Index.text([
          {
            blockIndex: this.#model.getBlockIndexById(fallback.block),
            dataKey: createDataKey(fallback.key),
            textRange: [fallback.offset, fallback.offset],
          },
        ]));

        return;
      }

      const { blockId, ...rest } = segment;

      kept.push({
        ...rest,
        blockIndex: this.#model.getBlockIndexById(blockId),
        textRange,
      });
    }

    caret.update(Index.text(kept));
  }
}
