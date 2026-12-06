import assert from 'node:assert/strict';
import test from 'node:test';
import { canBorrow, shouldSendReminder } from '../src/library.mjs';

test('[LOAN-AC-001] reject at the loan limit', () => assert.equal(canBorrow(3), false));
test('[LOAN-AC-002] accept below the loan limit', () => assert.equal(canBorrow(2), true));
test('[NOTIFY-AC-001] enabled overdue reminders', () => assert.equal(shouldSendReminder(true, true), true));
