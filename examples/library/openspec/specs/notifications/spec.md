# Notifications Specification

## Purpose

Defines notification preferences and overdue reminders.

## Requirements

### Requirement: [NOTIFY-FR-001] Overdue reminder
The system SHALL notify members with overdue books when reminders are enabled.

#### Scenario: [NOTIFY-AC-001] Reminders enabled
- **WHEN** an enabled member has an overdue book
- **THEN** an overdue reminder is sent
