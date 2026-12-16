## ADDED Requirements

### Requirement: Splitting removes the inputs after the split
`BlocksManager.splitBlock` SHALL remove from the original block exactly the inputs after the split position, including when text nodes are stored directly in an array, where removing one shifts the keys of the next ones.

#### Scenario: Splitting a block with text nodes in an array
- **GIVEN** a block whose tool can be split, with text nodes at `items.0` to `items.4`
- **WHEN** it is split inside `items.1`
- **THEN** the original block has `items.0` and the first part of `items.1`, and the new block has the second part of `items.1` followed by the other three items in order
