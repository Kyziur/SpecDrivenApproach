const MAX_LOANS = 3;

// sdd:implements LOAN-BR-001
export function canBorrow(activeLoans) {
  return activeLoans < MAX_LOANS;
}

// sdd:implements NOTIFY-FR-001
export function shouldSendReminder(enabled, overdue) {
  return enabled && overdue;
}
