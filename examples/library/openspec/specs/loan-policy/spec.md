# Loan policy Specification

## Purpose

Defines how many concurrent book loans a library member can hold and how excess borrowing is rejected.

## Requirements

### Requirement: Concurrent loan limit
The system SHALL reject new loans when a member already has three active loans.

#### Scenario: Member reaches the limit
- **WHEN** a member with three active loans requests another loan
- **THEN** the request is rejected

#### Scenario: Member below the limit
- **WHEN** a member with two active loans requests another loan
- **THEN** the request is accepted
