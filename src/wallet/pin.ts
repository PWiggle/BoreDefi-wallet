/**
 * PIN rules and lockout. There is deliberately no PIN hash here any more: the only way to check a PIN is to
 * open the vault with it (scrypt + this phone's secure keys, see vault-v4.ts / vault-session.ts).
 */
export { clearedPinLockState, isValidPin, lockoutMsAfterFailures, nextPinLockState, remainingLockMs } from './pin-policy';
