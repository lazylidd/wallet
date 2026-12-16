import { Injectable } from '@nestjs/common';
import { Prisma } from './generated/prisma/client.js';
import { accountTotals, type AccountTotals, monthlyStats } from './ledger.js';
import { PrismaService } from './prisma/prisma.service.js';
import type { Account, MonthlyStat, User } from './wallet.types.js';

type Selection = { accounts: boolean; history: boolean; stats: boolean };

@Injectable()
export class WalletService {
  constructor(private readonly prisma: PrismaService) {}

  user(name: string, selection: Selection): Promise<User | null> {
    return this.prisma.$transaction(
      async (tx) => {
        const [user] = await tx.$queryRaw<{ name: string; ids: number[] }[]>`
          SELECT u.name, ARRAY(
            SELECT a.id FROM accounts a WHERE a.user_id = u.id ORDER BY a.id
          ) AS ids
          FROM users u WHERE u.name = ${name}
        `;
        if (!user) return null;

        const { ids } = user;
        if (!ids.length) return { name, accounts: [], monthlyStats: [] };

        const accounts: Account[] = [];
        if (selection.accounts) {
          const totals = await tx.$queryRaw<AccountTotals[]>(
            accountTotals(ids),
          );
          for (const row of totals) accounts.push({ ...row, transactions: [] });
          if (selection.history) await loadHistory(tx, accounts);
        }

        const stats = selection.stats
          ? await tx.$queryRaw<MonthlyStat[]>(monthlyStats(ids))
          : [];
        return { name: user.name, accounts, monthlyStats: stats };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
}

async function loadHistory(tx: Prisma.TransactionClient, accounts: Account[]) {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const ids = [...byId.keys()];
  const rows = await tx.transaction.findMany({
    where: {
      OR: [{ accountFromId: { in: ids } }, { accountToId: { in: ids } }],
    },
    select: {
      id: true,
      amount: true,
      status: true,
      createdAt: true,
      accountFromId: true,
      accountToId: true,
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });

  for (const { accountFromId, accountToId, amount, ...entry } of rows) {
    const value = amount.toFixed(2);
    if (accountFromId !== null) {
      byId
        .get(accountFromId)
        ?.transactions.push({ ...entry, amount: '-' + value });
    }
    if (accountToId !== null) {
      byId.get(accountToId)?.transactions.push({ ...entry, amount: value });
    }
  }
}
