# Кошелёк

GraphQL API на NestJS и PostgreSQL. У одного пользователя может быть несколько счетов в одной валюте. У Alice, например, два долларовых счёта.

[Ответы для Alice, Bob и Charlie](#ответы-для-alice-bob-и-charlie) можно посмотреть без запуска проекта. В [DECISIONS.md](DECISIONS.md) на примерах из базы разобрано, почему на счёте бывает больше денег, чем можно потратить, и как возвраты попадают в статистику.

## Запуск

Для клонирования нужен Git с поддержкой SHA-256. Запустите Docker Compose из корня проекта.

```sh
docker compose up
```

Подойдёт и `make up`. Создавать `.env` для первого запуска не нужно.

Когда [/health](http://127.0.0.1:3100/health) вернёт `{"status":"ok"}`, запросите счета Alice из второго терминала. Для Bash можно скопировать команду целиком.

```sh
curl -sS http://127.0.0.1:3100/graphql \
  -H 'Content-Type: application/json' \
  --data '{"query":"{ user(name: \"Alice\") { accounts { id currency balance available } } }"}'
```

У Alice четыре счёта. На первом должно быть 5723,68 доллара, из них доступны 5423,68. Ещё 300 долларов магазин зарезервировал, но пока не списал.

В `docker compose ps -a` вы увидите две работающие реплики и один остановленный контейнер `migrate`. Статус `Exited (0)` у него означает, что миграции прошли успешно. Если открыть `docker compose logs -f nginx` и несколько раз повторить запрос, в логе будут видны адреса обеих реплик.

## Как проверить перевод

У Alice и Charlie есть по пустому счёту в фунтах. Пополним счёт Alice на 10 фунтов, спишем 7,99 за покупку и отправим остаток Charlie.

В GraphQL-клиенте укажите адрес `http://127.0.0.1:3100/graphql` и выполните мутацию.

```graphql
mutation {
  topUp: deposit(accountId: 104, amount: "10.00", key: "demo-in") {
    id amount status createdAt
  }
  spend: withdraw(accountId: 104, amount: "7.99", key: "demo-out") {
    id amount status createdAt
  }
  send: transfer(from: 104, to: 302, amount: "2.01", key: "demo-send") {
    id amount status createdAt
  }
}
```

Проверьте оба счёта. У Alice на счёте 104 снова будет ноль, а у Charlie на счёте 302 будет 2,01 GBP. Теперь попробуйте отправить ту же мутацию ещё раз. Сервер вернёт те же три ID, и остатки не изменятся.

Хотя запрос один, каждая операция проходит отдельно. Если перевод не удастся, пополнение и покупка останутся в истории.

Сумму передавайте строкой, например `"10"` или `"7.99"`. Целая часть может занимать до 18 цифр, дробная до двух. Значение `"7.999"` сервер отклонит без округления.

Для каждой новой операции нужен свой `key`. Если ответ потерялся, повторите запрос с прежним ключом. Сервер узнает уже проведённый платёж по ключу и сверит сумму и счета. Если платёж не прошёл, ключ останется свободным. Для ключа подойдёт UUID или любая строка длиной от 1 до 128 символов из латинских букв, цифр и `._:-`.

| Код в `errors[].extensions.code` | Что проверить |
| --- | --- |
| `BAD_USER_INPUT` | Сумма должна быть положительной. Проверьте также формат ключа и ID счетов. Перевод на тот же счёт запрещён |
| `ACCOUNT_NOT_FOUND` | Есть ли такой счёт в базе |
| `CURRENCY_MISMATCH` | У отправителя и получателя должны совпадать валюты |
| `INSUFFICIENT_FUNDS` | Хватает ли денег с учётом резервов. Сравните сумму с `available` |
| `IDEMPOTENCY_CONFLICT` | С этим ключом уже прошла операция с другой суммой или другими счетами |
| `UNAUTHENTICATED` | При включённой проверке доступа нужен верный ключ в заголовке `Authorization` |

## Тесты

`make test` запускает [интеграционные тесты](test/wallet.test.mjs) в отдельном проекте Compose с базой в памяти. Основной кошелёк можно оставить запущенным. Тесты не займут его порт и не затронут ваши данные.

Без Make выполните те же команды вручную.

```sh
docker compose -p wallet-e2e -f docker-compose.yml -f compose.test.yml up --build --force-recreate -d --wait
docker compose -p wallet-e2e -f docker-compose.yml -f compose.test.yml run --rm --no-deps test
docker compose -p wallet-e2e -f docker-compose.yml -f compose.test.yml down
```

Чтобы проверить сборку вне Docker, установите Node.js 24 и по очереди выполните `npm ci`, `npm run generate`, `npm run lint` и `npm run build`.

## Настройки

По умолчанию nginx доступен только на `127.0.0.1:3100`. Если порт занят, скопируйте [`.env.example`](.env.example) в `.env` и поменяйте `WALLET_PORT`.

В локальном примере запросы проходят без авторизации. Если задать `WALLET_API_KEY`, для каждого запроса к GraphQL понадобится заголовок `Authorization: Bearer <ключ>`. При `ALLOW_ANONYMOUS=false` приложение откажется запускаться без ключа.

Ключ даёт доступ ко всем счетам. За пределами локального стенда храните его на стороне доверенного сервиса, который проверяет права пользователя на конкретный счёт. Отключите анонимный доступ, настройте HTTPS на входе и замените оба демонстрационных пароля. Для `POSTGRES_PASSWORD` и `WALLET_DB_PASSWORD` подойдут разные случайные строки из букв и цифр. Пароли попадают в URL подключения к базе.

Команда `docker compose down` останавливает сервисы и сохраняет том PostgreSQL. При следующем запуске останутся и платежи, и пароли уже созданных ролей. Для смены этих паролей одной правки `.env` недостаточно. После изменений в коде используйте `docker compose up --build`.

## Ответы для Alice, Bob и Charlie

Здесь сохранены ответы на запрос из задания. Они получены через nginx сразу после загрузки 70 исходных операций. Если хотите сверить цифры, выполните запрос до примера с переводом.

```graphql
query {
  user(name: "Alice") {
    name
    accounts {
      currency
      balance
      available
      transactions { amount createdAt }
    }
    monthlyStats {
      month
      income
      expense
      count
    }
  }
}
```

Для Bob и Charlie достаточно поменять имя. Регистр важен. В базе у `Alice` и `alice` разные счета. Если такого имени нет, сервер вернёт `user: null`.

В исходном запросе у Alice дважды встречается USD и дважды февраль 2026 года. Чтобы различить счета, добавьте `id` в `accounts`. Чтобы различить строки за февраль, добавьте `currency` в `monthlyStats`. Первая строка в евро, вторая в долларах. Для сверки баланса пригодится ещё `transactions.status`, потому что в истории видны и резервы, и отклонённые платежи.

| Владелец | Счёт | Валюта | Баланс | Доступно |
| --- | ---: | --- | ---: | ---: |
| Alice | 101 | USD | 5723.68 | 5423.68 |
| Alice | 102 | USD | 501.23 | 301.23 |
| Alice | 103 | EUR | 972.62 | 972.62 |
| Alice | 104 | GBP | 0.00 | 0.00 |
| Bob | 201 | USD | 620.57 | 560.57 |
| Bob | 202 | EUR | 309.40 | 309.40 |
| Bob | 203 | EUR | 150.00 | 116.67 |
| Charlie | 301 | USD | 1047.23 | 1047.23 |
| Charlie | 302 | GBP | 0.00 | 0.00 |

<details>
<summary>Alice, полный ответ</summary>

```json
{
  "data": {
    "user": {
      "name": "Alice",
      "accounts": [
        {
          "currency": "USD",
          "balance": "5723.68",
          "available": "5423.68",
          "transactions": [
            {"amount": "2500.10", "createdAt": "2025-12-15T09:00:00.000Z"},
            {"amount": "0.10", "createdAt": "2026-01-02T10:00:00.000Z"},
            {"amount": "0.20", "createdAt": "2026-01-02T10:05:00.000Z"},
            {"amount": "-45.67", "createdAt": "2026-01-05T18:00:00.000Z"},
            {"amount": "-45.67", "createdAt": "2026-01-06T03:00:00.000Z"},
            {"amount": "-1000.00", "createdAt": "2026-01-10T12:00:00.000Z"},
            {"amount": "2500.10", "createdAt": "2026-01-15T09:00:00.000Z"},
            {"amount": "-199.99", "createdAt": "2026-01-20T14:00:00.000Z"},
            {"amount": "50.00", "createdAt": "2026-01-25T11:00:00.000Z"},
            {"amount": "-20.00", "createdAt": "2026-01-31T23:59:59.999Z"},
            {"amount": "0.30", "createdAt": "2026-02-01T00:00:00.000Z"},
            {"amount": "-12.34", "createdAt": "2026-02-01T04:30:00.000Z"},
            {"amount": "49.99", "createdAt": "2026-02-03T11:00:00.000Z"},
            {"amount": "-33.33", "createdAt": "2026-02-10T10:00:00.000Z"},
            {"amount": "-33.33", "createdAt": "2026-02-11T10:00:00.000Z"},
            {"amount": "-33.33", "createdAt": "2026-02-12T10:00:00.000Z"},
            {"amount": "-150.00", "createdAt": "2026-02-14T10:00:00.000Z"},
            {"amount": "75.25", "createdAt": "2026-02-15T10:00:00.000Z"},
            {"amount": "-1100.00", "createdAt": "2026-02-20T12:00:00.000Z"},
            {"amount": "100.00", "createdAt": "2026-02-28T22:00:00.000Z"},
            {"amount": "-300.00", "createdAt": "2026-03-05T10:00:00.000Z"},
            {"amount": "-80.00", "createdAt": "2026-03-06T10:00:00.000Z"},
            {"amount": "-64.50", "createdAt": "2026-03-07T10:00:00.000Z"},
            {"amount": "-25.00", "createdAt": "2026-03-08T10:00:00.000Z"},
            {"amount": "-25.00", "createdAt": "2026-03-09T10:00:00.000Z"},
            {"amount": "1000.00", "createdAt": "2026-03-10T10:00:00.000Z"},
            {"amount": "2500.10", "createdAt": "2026-03-12T09:00:00.000Z"},
            {"amount": "500.00", "createdAt": "2026-03-20T12:00:00.000Z"},
            {"amount": "200.00", "createdAt": "2026-04-01T12:00:00.000Z"},
            {"amount": "-9.97", "createdAt": "2026-12-01T08:00:00.000Z"}
          ]
        },
        {
          "currency": "USD",
          "balance": "501.23",
          "available": "301.23",
          "transactions": [
            {"amount": "1000.00", "createdAt": "2026-01-10T12:00:00.000Z"},
            {"amount": "1.23", "createdAt": "2026-02-01T00:00:01.000Z"},
            {"amount": "-500.00", "createdAt": "2026-03-20T12:00:00.000Z"},
            {"amount": "-200.00", "createdAt": "2026-04-01T12:00:00.000Z"}
          ]
        },
        {
          "currency": "EUR",
          "balance": "972.62",
          "available": "972.62",
          "transactions": [
            {"amount": "1012.00", "createdAt": "2026-02-20T12:00:00.000Z"},
            {"amount": "-19.99", "createdAt": "2026-02-22T10:00:00.000Z"},
            {"amount": "-19.99", "createdAt": "2026-02-23T10:00:00.000Z"},
            {"amount": "-19.99", "createdAt": "2026-02-24T10:00:00.000Z"},
            {"amount": "19.99", "createdAt": "2026-03-03T10:00:00.000Z"},
            {"amount": "0.70", "createdAt": "2026-03-25T10:00:00.000Z"},
            {"amount": "-0.10", "createdAt": "2026-03-26T10:00:00.000Z"},
            {"amount": "-500.00", "createdAt": "2026-04-02T10:00:00.000Z"}
          ]
        },
        {
          "currency": "GBP",
          "balance": "0.00",
          "available": "0.00",
          "transactions": []
        }
      ],
      "monthlyStats": [
        {"month": "2025-12", "income": "2500.10", "expense": "0.00", "count": 1},
        {"month": "2026-01", "income": "2550.40", "expense": "265.66", "count": 7},
        {"month": "2026-02", "income": "1012.00", "expense": "59.97", "count": 4},
        {"month": "2026-02", "income": "226.77", "expense": "1212.33", "count": 10},
        {"month": "2026-03", "income": "20.69", "expense": "0.10", "count": 3},
        {"month": "2026-03", "income": "2500.10", "expense": "64.50", "count": 2},
        {"month": "2026-12", "income": "0.00", "expense": "9.97", "count": 1}
      ]
    }
  }
}
```

</details>

<details>
<summary>Bob, полный ответ</summary>

```json
{
  "data": {
    "user": {
      "name": "Bob",
      "accounts": [
        {
          "currency": "USD",
          "balance": "620.57",
          "available": "560.57",
          "transactions": [
            {"amount": "1800.00", "createdAt": "2026-01-15T09:00:00.000Z"},
            {"amount": "-250.00", "createdAt": "2026-01-20T10:00:00.000Z"},
            {"amount": "125.00", "createdAt": "2026-02-02T10:00:00.000Z"},
            {"amount": "150.00", "createdAt": "2026-02-14T10:00:00.000Z"},
            {"amount": "-75.25", "createdAt": "2026-02-15T10:00:00.000Z"},
            {"amount": "-500.00", "createdAt": "2026-02-18T12:00:00.000Z"},
            {"amount": "-88.88", "createdAt": "2026-03-01T07:59:59.999Z"},
            {"amount": "-400.00", "createdAt": "2026-03-10T10:00:00.000Z"},
            {"amount": "-0.10", "createdAt": "2026-03-15T10:00:00.000Z"},
            {"amount": "-0.10", "createdAt": "2026-03-16T10:00:00.000Z"},
            {"amount": "-0.10", "createdAt": "2026-03-17T10:00:00.000Z"},
            {"amount": "-60.00", "createdAt": "2026-03-18T10:00:00.000Z"},
            {"amount": "10.00", "createdAt": "2026-03-19T10:00:00.000Z"},
            {"amount": "400.00", "createdAt": "2026-04-05T10:00:00.000Z"},
            {"amount": "-400.00", "createdAt": "2026-04-20T10:00:00.000Z"}
          ]
        },
        {
          "currency": "EUR",
          "balance": "309.40",
          "available": "309.40",
          "transactions": [
            {"amount": "460.00", "createdAt": "2026-02-18T12:00:00.000Z"},
            {"amount": "-200.00", "createdAt": "2026-02-19T10:00:00.000Z"},
            {"amount": "50.00", "createdAt": "2026-03-01T10:00:00.000Z"},
            {"amount": "-0.70", "createdAt": "2026-03-25T10:00:00.000Z"},
            {"amount": "0.10", "createdAt": "2026-03-26T10:00:00.000Z"}
          ]
        },
        {
          "currency": "EUR",
          "balance": "150.00",
          "available": "116.67",
          "transactions": [
            {"amount": "200.00", "createdAt": "2026-02-19T10:00:00.000Z"},
            {"amount": "-50.00", "createdAt": "2026-03-01T10:00:00.000Z"},
            {"amount": "-33.33", "createdAt": "2026-03-02T10:00:00.000Z"},
            {"amount": "100.00", "createdAt": "2026-03-04T10:00:00.000Z"}
          ]
        }
      ],
      "monthlyStats": [
        {"month": "2026-01", "income": "1800.00", "expense": "250.00", "count": 2},
        {"month": "2026-02", "income": "460.00", "expense": "0.00", "count": 1},
        {"month": "2026-02", "income": "125.00", "expense": "575.25", "count": 3},
        {"month": "2026-03", "income": "0.10", "expense": "0.70", "count": 2},
        {"month": "2026-03", "income": "10.00", "expense": "489.18", "count": 6},
        {"month": "2026-04", "income": "400.00", "expense": "400.00", "count": 2}
      ]
    }
  }
}
```

</details>

<details>
<summary>Charlie, полный ответ</summary>

```json
{
  "data": {
    "user": {
      "name": "Charlie",
      "accounts": [
        {
          "currency": "USD",
          "balance": "1047.23",
          "available": "1047.23",
          "transactions": [
            {"amount": "1000.00", "createdAt": "2026-01-01T01:00:00.000Z"},
            {"amount": "250.00", "createdAt": "2026-01-20T10:00:00.000Z"},
            {"amount": "-77.77", "createdAt": "2026-01-22T10:00:00.000Z"},
            {"amount": "-125.00", "createdAt": "2026-02-02T10:00:00.000Z"},
            {"amount": "-120.00", "createdAt": "2026-02-05T10:00:00.000Z"},
            {"amount": "-120.00", "createdAt": "2026-02-06T10:00:00.000Z"},
            {"amount": "120.00", "createdAt": "2026-03-02T10:00:00.000Z"},
            {"amount": "-5000.00", "createdAt": "2026-03-03T10:00:00.000Z"}
          ]
        },
        {
          "currency": "GBP",
          "balance": "0.00",
          "available": "0.00",
          "transactions": [
            {"amount": "300.00", "createdAt": "2026-03-04T10:00:00.000Z"},
            {"amount": "300.00", "createdAt": "2026-03-05T10:00:00.000Z"}
          ]
        }
      ],
      "monthlyStats": [
        {"month": "2026-01", "income": "1250.00", "expense": "77.77", "count": 3},
        {"month": "2026-02", "income": "0.00", "expense": "245.00", "count": 2},
        {"month": "2026-03", "income": "120.00", "expense": "0.00", "count": 1}
      ]
    }
  }
}
```

</details>
