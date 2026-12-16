import { Prisma } from './generated/prisma/client.js';

export type AccountTotals = {
  id: number;
  currency: string;
  balance: string;
  available: string;
};

export function accountTotals(accountIds: number[]): Prisma.Sql {
  return Prisma.sql`
    WITH totals AS (
      SELECT a.id, a.currency,
        COALESCE(SUM(t.amount) FILTER (
          WHERE t.account_to = a.id AND t.status = 'COMPLETED'
        ), 0.00) - COALESCE(SUM(t.amount) FILTER (
          WHERE t.account_from = a.id AND t.status = 'COMPLETED'
        ), 0.00) AS balance,
        COALESCE(SUM(t.amount) FILTER (
          WHERE t.account_from = a.id AND t.status = 'HELD'
            AND NOT EXISTS (
              SELECT 1 FROM transactions child
              WHERE child.parent_id = t.id AND child.status IN ('COMPLETED', 'FAILED')
            )
        ), 0.00) AS reserved
      FROM accounts a
      LEFT JOIN transactions t ON t.account_from = a.id OR t.account_to = a.id
      WHERE a.id IN (${Prisma.join(accountIds)})
      GROUP BY a.id
    )
    SELECT id, currency, balance::text, (balance - reserved)::text AS available
    FROM totals
    ORDER BY id
  `;
}

export function monthlyStats(accountIds: number[]): Prisma.Sql {
  return Prisma.sql`
    WITH owned AS (
      SELECT id, currency FROM accounts WHERE id IN (${Prisma.join(accountIds)})
    )
    SELECT to_char(t.created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month, a.currency,
      COALESCE(SUM(t.amount) FILTER (WHERE t.account_to = a.id), 0.00)::text AS income,
      COALESCE(SUM(t.amount) FILTER (WHERE t.account_from = a.id), 0.00)::text AS expense,
      COUNT(*)::int AS count
    FROM owned a
    JOIN transactions t ON t.account_from = a.id OR t.account_to = a.id
    WHERE t.status = 'COMPLETED'
      AND NOT EXISTS (
        SELECT 1 FROM owned other
        WHERE other.id = CASE WHEN t.account_to = a.id THEN t.account_from ELSE t.account_to END
      )
    GROUP BY month, a.currency
    ORDER BY month, a.currency
  `;
}
