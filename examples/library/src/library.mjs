const MAX_LOANS = 3;

export function canBorrow(activeLoans) {
  return activeLoans < MAX_LOANS;
}

export function shouldSendReminder(enabled, overdue) {
  return enabled && overdue;
}
