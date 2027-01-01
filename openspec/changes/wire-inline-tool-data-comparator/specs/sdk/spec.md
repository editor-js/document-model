## ADDED Requirements

### Requirement: Inline tool data comparator
The `InlineTool` instance contract SHALL declare an optional `isSameData(a?, b?): boolean`. When an inline tool implements it, the editor SHALL register it with the model under the tool's registered name, before any document content is formatted with that tool. A tool that doesn't implement `isSameData` SHALL keep the model's default deep structural comparison.

#### Scenario: Inline tool provides a comparator
- **GIVEN** an inline tool whose `isSameData` compares only `id`, registered via `use()`
- **WHEN** the tool is applied to two adjacent ranges with data that has the same `id` and different `label` values
- **THEN** the editor reports one fragment of that tool over both ranges

#### Scenario: Inline tool provides no comparator
- **GIVEN** an inline tool without `isSameData`, registered via `use()`
- **WHEN** the tool is applied to two adjacent ranges with data that has the same `id` and different `label` values
- **THEN** the editor reports two separate fragments of that tool
