# Loan policy Specification

## Purpose

Defines concurrent book loan limits and borrowing eligibility.

## Requirements

### Requirement: [LOAN-BR-001] Concurrent loan limit
The system SHALL reject new loans when a member already has three active loans.

#### Scenario: [LOAN-AC-001] Member reaches the limit
- **WHEN** a member with three active loans requests another loan
- **THEN** the request is rejected

#### Scenario: [LOAN-AC-002] Member below the limit
- **WHEN** a member with two active loans requests another loan
- **THEN** the request is accepted
