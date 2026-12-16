import assert from 'node:assert/strict';
import test from 'node:test';

const url = process.env.WALLET_URL;
assert.ok(url, 'Provide WALLET_URL for a fresh test database or run make test');
const apiKey = process.env.WALLET_API_KEY;

async function graphql(query, variables) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(response.status, 200);
  return response.json();
}

function data(result) {
  assert.ifError(result.errors?.[0]);
  return result.data;
}

async function user(name, fields) {
  const result = await graphql(
    `query ($name: String!) { user(name: $name) { ${fields} } }`,
    { name },
  );
  return data(result).user;
}

function mutate(operation) {
  return graphql(`mutation { tx: ${operation} { id amount status } }`);
}

async function fails(operation, code) {
  const result = await mutate(operation);
  assert.equal(result.errors?.[0].extensions.code, code, operation);
}

const balances = 'accounts { id balance available }';
const stats = 'monthlyStats { month currency income expense count }';

test('the configured key is required', { skip: !apiKey }, async () => {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: '{ user(name: "Alice") { name } }' }),
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 401);
});

test('aliases and fragments can select history without monthly totals', async () => {
  const result = await graphql(`
    query {
      user(name: "Charlie") {
        a: accounts {
          ...history
        }
      }
    }
    fragment history on Account {
      t: transactions {
        amount
      }
    }
  `);
  assert.deepEqual(data(result).user.a[1].t, [
    { amount: '300.00' },
    { amount: '300.00' },
  ]);
});

test('user names match exactly, including case', async () => {
  assert.equal(await user('ALICE', 'name'), null);
  assert.deepEqual(await user('alice', 'accounts { id }'), {
    accounts: [{ id: 401 }],
  });
  assert.deepEqual(await user('Dave', `${balances} ${stats}`), {
    accounts: [],
    monthlyStats: [],
  });
});

test('only unresolved outgoing holds reduce available funds', async () => {
  const alice = await user('Alice', balances);
  assert.deepEqual(alice.accounts, [
    { id: 101, balance: '5723.68', available: '5423.68' },
    { id: 102, balance: '501.23', available: '301.23' },
    { id: 103, balance: '972.62', available: '972.62' },
    { id: 104, balance: '0.00', available: '0.00' },
  ]);
  await fails(
    'withdraw(accountId: 102, amount: "301.24", key: "held")',
    'INSUFFICIENT_FUNDS',
  );
});

test('history includes failed entries and orders signed amounts by UTC time', async () => {
  const { accounts } = await user(
    'Alice',
    'accounts { id transactions { id amount status createdAt } }',
  );
  const history = accounts.find((a) => a.id === 101).transactions;
  assert.deepEqual(
    history.slice(9, 12).map((tx) => tx.id),
    [10, 12, 11],
  );
  assert.deepEqual(history[11], {
    id: 11,
    amount: '-12.34',
    status: 'COMPLETED',
    createdAt: '2026-02-01T04:30:00.000Z',
  });
  assert.equal(history.find((tx) => tx.id === 17).status, 'FAILED');
  assert.deepEqual(accounts.find((a) => a.id === 104).transactions, []);
});

test('monthly totals separate currencies and exclude internal transfers', async () => {
  const { monthlyStats } = await user('Alice', stats);
  assert.deepEqual(
    monthlyStats.map((s) => [
      s.month,
      s.currency,
      s.income,
      s.expense,
      s.count,
    ]),
    [
      ['2025-12', 'USD', '2500.10', '0.00', 1],
      ['2026-01', 'USD', '2550.40', '265.66', 7],
      ['2026-02', 'EUR', '1012.00', '59.97', 4],
      ['2026-02', 'USD', '226.77', '1212.33', 10],
      ['2026-03', 'EUR', '20.69', '0.10', 3],
      ['2026-03', 'USD', '2500.10', '64.50', 2],
      ['2026-12', 'USD', '0.00', '9.97', 1],
    ],
  );
  const bob = await user('Bob', stats);
  assert.deepEqual(bob.monthlyStats.at(-1), {
    month: '2026-04',
    currency: 'USD',
    income: '400.00',
    expense: '400.00',
    count: 2,
  });
});

test('invalid amounts and incompatible accounts are rejected', async () => {
  for (const amount of ['0', '-1', '1.001', '1e2', '1000000000000000000']) {
    await fails(
      `deposit(accountId: 104, amount: "${amount}", key: "bad")`,
      'BAD_USER_INPUT',
    );
  }
  await fails(
    'transfer(from: 104, to: 104, amount: "1", key: "self")',
    'BAD_USER_INPUT',
  );
  await fails(
    'transfer(from: 101, to: 103, amount: "1", key: "fx")',
    'CURRENCY_MISMATCH',
  );
  await fails(
    'deposit(accountId: 999, amount: "1", key: "missing")',
    'ACCOUNT_NOT_FOUND',
  );
});

test('concurrent retries credit once and competing withdrawals cannot overdraw', async () => {
  const deposit = 'deposit(accountId: 104, amount: "10.00", key: "credit")';
  const receipts = await Promise.all([mutate(deposit), mutate(deposit)]);
  const [first, second] = receipts.map(data);
  assert.equal(first.tx.status, 'COMPLETED');
  assert.equal(first.tx.id, 71);
  assert.equal(first.tx.amount, '10.00');
  assert.deepEqual(second, first);
  await fails(
    'deposit(accountId: 104, amount: "11", key: "credit")',
    'IDEMPOTENCY_CONFLICT',
  );

  const withdrawals = await Promise.all(
    ['a', 'b'].map((key) =>
      mutate(`withdraw(accountId: 104, amount: "7.99", key: "debit-${key}")`),
    ),
  );
  const codes = withdrawals.map(
    (r) => r.errors?.[0].extensions.code ?? r.data.tx.status,
  );
  assert.deepEqual(codes.sort(), ['COMPLETED', 'INSUFFICIENT_FUNDS']);
  const alice = await user('Alice', balances);
  assert.equal(alice.accounts.find((a) => a.id === 104).available, '2.01');

  const transfer = 'transfer(from: 104, to: 302, amount: "2.01", key: "send")';
  const sent = data(await mutate(transfer));
  assert.equal(sent.tx.status, 'COMPLETED');
  assert.deepEqual(data(await mutate(transfer)), sent);
  const sender = await user('Alice', balances);
  const receiver = await user('Charlie', balances);
  assert.equal(sender.accounts.find((a) => a.id === 104).balance, '0.00');
  assert.equal(receiver.accounts.find((a) => a.id === 302).available, '2.01');
});

test('opposite transfers preserve the sum and a failed transfer moves nothing', async () => {
  const before = await user('Alice', balances);
  const operations = [
    mutate('transfer(from: 101, to: 102, amount: "1.11", key: "pair-1")'),
    mutate('transfer(from: 102, to: 101, amount: "1.11", key: "pair-2")'),
  ];
  (await Promise.all(operations)).forEach(data);
  await fails(
    'transfer(from: 102, to: 101, amount: "301.24", key: "insufficient")',
    'INSUFFICIENT_FUNDS',
  );
  assert.deepEqual(await user('Alice', balances), before);
});

test('a cent survives beyond the safe integer range of JavaScript', async () => {
  const amount = '9007199254740993.01';
  const deposit = `deposit(accountId: 104, amount: "${amount}", key: "large")`;
  assert.equal(data(await mutate(deposit)).tx.amount, amount);
  const { accounts } = await user('Alice', balances);
  assert.equal(accounts.find((a) => a.id === 104).available, amount);
});
