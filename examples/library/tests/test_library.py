import unittest
from src.library import can_borrow


class LoanPolicyTests(unittest.TestCase):
    def test_below_limit(self):
        self.assertTrue(can_borrow(2))

    def test_at_limit(self):
        self.assertFalse(can_borrow(3))
