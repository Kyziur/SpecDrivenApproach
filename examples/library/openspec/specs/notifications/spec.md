# Notifications Specification

## Purpose

Defines notification preferences and the delivery of reminders to library members about overdue books.

## Requirements

### Requirement: Overdue reminder
The system SHALL notify members with overdue books when reminders are enabled.

#### Scenario: Reminders enabled
- **WHEN** an enabled member has an overdue book
- **THEN** an overdue reminder is sent
