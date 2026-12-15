import jwt from 'jsonwebtoken';
import { ForbiddenError } from '../errors/Errors';

/**
 * Checks that the payments token (signed with `signUserToken`) is valid and was issued for that customer.
 *
 * @returns The id of the customer the token was issued for.
 * @throws {ForbiddenError} When the token is invalid, has expired or belongs to another customer.
 */
export function verifyUserToken(token: string, customerId: string, secret: string): string {
  let tokenCustomerId: string | undefined;

  try {
    ({ customerId: tokenCustomerId } = jwt.verify(token, secret) as { customerId?: string });
  } catch {
    throw new ForbiddenError();
  }

  if (!tokenCustomerId || tokenCustomerId !== customerId) {
    throw new ForbiddenError();
  }

  return tokenCustomerId;
}
