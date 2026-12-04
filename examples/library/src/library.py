MAX_LOANS = 3


def can_borrow(active_loans: int) -> bool:
    return active_loans < MAX_LOANS
