import assert from 'node:assert/strict';
import test from 'node:test';
import { canBorrow, shouldSendReminder } from '../src/library.mjs';

// sdd:tests LOAN-AC-001
test('reject at the loan limit', () => assert.equal(canBorrow(3), false));

// sdd:tests LOAN-AC-002
test('accept below the loan limit', () => assert.equal(canBorrow(2), true));

// sdd:tests NOTIFY-AC-001
test('enabled overdue reminders', () => assert.equal(shouldSendReminder(true, true), true));
