import { Injectable } from '@nestjs/common';
import { GraphQLError } from 'graphql';
import { Prisma } from './generated/prisma/client.js';
import { accountTotals, type AccountTotals } from './ledger.js';
import { PrismaService } from './prisma/prisma.service.js';

type Payment = {
  from: number | null;
  to: number | null;
  amount: string;
  key: string;
};

function reject(code: string, message: string): never {
  throw new GraphQLError(message, { extensions: { code } });
}

function validate({ from, to, key, amount }: Payment) {
  const ids = [from, to].filter((id) => id !== null);
  if (
    !ids.length ||
    ids.some((id) => !Number.isInteger(id) || id < 1 || id > 2147483647)
  ) {
    reject('BAD_USER_INPUT', 'Expected a positive account ID.');
  }
  if (from === to) {
    reject('BAD_USER_INPUT', 'Choose two different accounts.');
  }
  if (typeof key !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(key)) {
    reject('BAD_USER_INPUT', 'Invalid idempotency key.');
  }
  if (
    typeof amount !== 'string' ||
    !/^(0|[1-9]\d{0,17})(\.\d{1,2})?$/.test(amount)
  ) {
    reject('BAD_USER_INPUT', 'Use up to 18 digits and two decimal places.');
  }
  const value = new Prisma.Decimal(amount);
  if (value.isZero()) {
    reject('BAD_USER_INPUT', 'Amount must be positive.');
  }
  return { ids, value };
}

@Injectable()
export class PaymentsService {
  constructor(private readonly prisma: PrismaService) {}

  execute(input: Payment) {
    const { ids, value } = validate(input);
    const { from, to, key } = input;

    return this.prisma.$transaction(
      async (tx) => {
        // A retry must see the first result even if the balance has since changed.
        await tx.$queryRaw`
          SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${key}::text, 0))
        `;
        const previous = await tx.transaction.findUnique({
          where: { requestKey: key },
        });
        if (previous) {
          if (
            previous.accountFromId !== from ||
            previous.accountToId !== to ||
            !previous.amount.equals(value)
          ) {
            reject(
              'IDEMPOTENCY_CONFLICT',
              'Key already used for a different payment.',
            );
          }
          return previous;
        }

        // Both directions of a transfer take the row locks in the same order.
        const accounts = await tx.$queryRaw<{ currency: string }[]>`
          SELECT currency FROM accounts
          WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE
        `;
        if (accounts.length !== ids.length) {
          reject('ACCOUNT_NOT_FOUND', 'Account not found.');
        }
        if (
          accounts.length === 2 &&
          accounts[0].currency !== accounts[1].currency
        ) {
          reject(
            'CURRENCY_MISMATCH',
            'Both accounts must use the same currency.',
          );
        }

        // At READ COMMITTED this separate query sees payments committed while waiting.
        if (from !== null) {
          const [source] = await tx.$queryRaw<AccountTotals[]>(
            accountTotals([from]),
          );
          if (value.gt(source.available)) {
            reject('INSUFFICIENT_FUNDS', 'Insufficient available funds.');
          }
        }

        return tx.transaction.create({
          data: {
            accountFromId: from,
            accountToId: to,
            amount: value,
            status: 'COMPLETED',
            requestKey: key,
          },
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }
}
