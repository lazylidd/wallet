import { Client, escapeLiteral } from 'pg';

// The local Compose stack provisions its own login, separate from the migrator.
const password = process.env.WALLET_DB_PASSWORD;
if (!password) throw new Error('Missing WALLET_DB_PASSWORD');
const db = new Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
try {
  await db.query('BEGIN');
  const role = await db.query(
    "SELECT 1 FROM pg_roles WHERE rolname = 'wallet_app'",
  );
  if (!role.rowCount) {
    await db.query(
      `CREATE ROLE wallet_app LOGIN PASSWORD ${escapeLiteral(password)}`,
    );
  }
  await db.query(`
    GRANT SELECT ON users, accounts, transactions TO wallet_app;
    GRANT INSERT ON transactions TO wallet_app;
    GRANT USAGE ON SEQUENCE transactions_id_seq TO wallet_app;
    -- SELECT FOR UPDATE requires UPDATE privilege on at least one column.
    GRANT UPDATE (id) ON accounts TO wallet_app;
  `);
  await db.query('COMMIT');
} finally {
  await db.end();
}
