## MODIFIED Requirements

### Requirement: Concurrent loan limit
The system SHALL reject new loans when a member already has five active loans.

#### Scenario: Member reaches the limit
- **WHEN** a member with five active loans requests another loan
- **THEN** the request is rejected

#### Scenario: Member below the limit
- **WHEN** a member with four active loans requests another loan
- **THEN** the request is accepted
