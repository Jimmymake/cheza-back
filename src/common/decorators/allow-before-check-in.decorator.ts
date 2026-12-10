import { SetMetadata } from '@nestjs/common';

export const ALLOW_BEFORE_CHECK_IN_KEY = 'allowBeforeCheckIn';
/**
 * Marks what a telemarketer may still do before checking in: signing in and
 * out, and the check-in itself.
 */
export const AllowBeforeCheckIn = () =>
  SetMetadata(ALLOW_BEFORE_CHECK_IN_KEY, true);
