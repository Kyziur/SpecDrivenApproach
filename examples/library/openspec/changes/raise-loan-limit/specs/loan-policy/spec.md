## MODIFIED Requirements

### Requirement: [LOAN-BR-001] Concurrent loan limit
The system SHALL reject new loans when a member already has five active loans.

#### Scenario: [LOAN-AC-001] Member reaches the limit
- **WHEN** a member with five active loans requests another loan
- **THEN** the request is rejected

#### Scenario: [LOAN-AC-002] Member below the limit
- **WHEN** a member with four active loans requests another loan
- **THEN** the request is accepted
