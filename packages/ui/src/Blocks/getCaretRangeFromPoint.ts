/**
 * Document with both ways to find a caret position from a point; each browser supports at least one
 */
interface CaretFromPointDocument {
  /** Standard method */
  caretPositionFromPoint?: (x: number, y: number) => {
    /** Node holding the position */
    offsetNode: Node;
    /** Offset in the node */
    offset: number;
  } | null;
  /** Older method, the only one in some Safari versions */
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
}

/**
 * Returns a collapsed range at the text position closest to a point of the viewport
 * @param x - horizontal coordinate, relative to the viewport
 * @param y - vertical coordinate, relative to the viewport
 * @returns the range, or null when there is no position at the point
 */
export function getCaretRangeFromPoint(x: number, y: number): Range | null {
  const doc = document as unknown as CaretFromPointDocument;

  if (doc.caretPositionFromPoint === undefined) {
    return doc.caretRangeFromPoint?.(x, y) ?? null;
  }

  const position = doc.caretPositionFromPoint(x, y);

  if (position === null) {
    return null;
  }

  const range = document.createRange();

  range.setStart(position.offsetNode, position.offset);

  return range;
}
