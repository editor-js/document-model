/**
 * Returns true if node is a line break
 *
 * <div>
 * <div>
 * <br>
 * </div>
 * </div>
 * @param node - node to check
 */
function isLineBreak(node: Node): boolean {
  return node.textContent?.length === 0 && node.nodeType === Node.ELEMENT_NODE && (node as Element).querySelector('br') !== null;
}

/**
 * Returns the text length of sibling nodes, counting a line break as one character
 * @param nodes - nodes to measure
 */
function getTextLength(nodes: Node[]): number {
  return nodes.reduce((acc, node) => acc + (isLineBreak(node) ? 1 : node.textContent?.length ?? 0), 0);
}

/**
 * Returns absolute caret offset from caret position in container to the start of the parent node (input)
 * @param parent - parent node containing the range
 * @param initialNode - exact node containing the caret
 * @param initialOffset - caret offset in the initial node: a character offset in a text node, a child index in an element
 */
export function getAbsoluteRangeOffset(parent: Node, initialNode: Node, initialOffset: number): number {
  if (!parent.contains(initialNode)) {
    throw new Error('Range is not contained by the parent node');
  }

  let node = initialNode;
  let offset = initialNode instanceof Text
    ? initialOffset
    : getTextLength(Array.from(initialNode.childNodes).slice(0, initialOffset));

  /**
   * Go up to the parent, adding the text before the node on each level
   */
  while (node !== parent) {
    const siblings = Array.from(node.parentNode!.childNodes);

    offset += getTextLength(siblings.slice(0, siblings.indexOf(node as ChildNode)));
    node = node.parentNode!;
  }

  return offset;
}
