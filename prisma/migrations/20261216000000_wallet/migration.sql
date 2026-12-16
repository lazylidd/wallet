BEGIN;

ALTER TABLE transactions
    ALTER COLUMN amount TYPE NUMERIC(20,2) USING amount::numeric(20,2),
    ALTER COLUMN created_at SET DEFAULT CURRENT_TIMESTAMP,
    ADD COLUMN request_key VARCHAR(128),
    ADD CONSTRAINT positive_amount CHECK (amount > 0 AND amount <> 'NaN'),
    ADD CONSTRAINT distinct_endpoints CHECK (account_from IS DISTINCT FROM account_to);

CREATE UNIQUE INDEX users_name_key ON users (name);
CREATE UNIQUE INDEX transactions_request_key_key ON transactions (request_key);
CREATE INDEX accounts_user_id_idx ON accounts (user_id);
CREATE INDEX transactions_account_from_idx ON transactions (account_from);
CREATE INDEX transactions_account_to_idx ON transactions (account_to);
CREATE INDEX transactions_parent_id_idx ON transactions (parent_id);

-- The seed supplied explicit IDs, bypassing all three sequences.
SELECT setval(pg_get_serial_sequence('users', 'id'), max(id)) FROM users;
SELECT setval(pg_get_serial_sequence('accounts', 'id'), max(id)) FROM accounts;
SELECT setval(pg_get_serial_sequence('transactions', 'id'), max(id)) FROM transactions;

COMMIT;
