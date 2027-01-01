## ADDED Requirements

### Requirement: Inline data equality per tool
The model SHALL resolve the comparator that decides data equality by inline tool name. When a comparator is registered for a tool, the model SHALL use it everywhere it compares two data objects of that tool. When none is registered, the model SHALL use the default deep structural comparison. A comparator SHALL affect only the tool it is registered for, and SHALL NOT be part of an operation or of serialized data.

#### Scenario: Adjacent formatting the tool considers equal is merged
- **GIVEN** a comparator for `mention` that compares only `id`, and a `TextNode` with text `abcd`
- **WHEN** mention `{ id: 1, label: 'Ann' }` is applied over `[0, 2]` and mention `{ id: 1, label: 'Anna' }` over `[2, 4]`
- **THEN** `getFragments()` returns a single mention fragment over `[0, 4]` with data `{ id: 1, label: 'Ann' }`

#### Scenario: Re-applying data the tool considers equal
- **GIVEN** the same comparator, and a `TextNode` with text `abcd` formatted with mention `{ id: 1, label: 'Ann' }` over `[0, 4]`
- **WHEN** mention `{ id: 1, label: 'Anna' }` is applied over `[1, 3]`
- **THEN** `getFragments()` still returns a single mention fragment over `[0, 4]` with data `{ id: 1, label: 'Ann' }`

#### Scenario: Data the tool considers different is kept separate
- **GIVEN** the same comparator, and a `TextNode` with text `abcd`
- **WHEN** mention `{ id: 1, label: 'Ann' }` is applied over `[0, 2]` and mention `{ id: 2, label: 'Ann' }` over `[2, 4]`
- **THEN** `getFragments()` returns two mention fragments, `[0, 2]` and `[2, 4]`, each with its own data

#### Scenario: Other tools keep the default comparison
- **GIVEN** the same comparator for `mention` and none for `link`, and a `TextNode` with text `abcd`
- **WHEN** link `{ id: 1, label: 'Ann' }` is applied over `[0, 2]` and link `{ id: 1, label: 'Anna' }` over `[2, 4]`
- **THEN** `getFragments()` returns two link fragments, `[0, 2]` and `[2, 4]`, each with its own data
