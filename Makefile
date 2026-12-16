tests = docker compose -p wallet-e2e -f docker-compose.yml -f compose.test.yml

.PHONY: up down test

up:
	docker compose up --build

down:
	docker compose down

test:
	@set -e; trap '$(tests) down' EXIT; \
	  $(tests) up --build --force-recreate -d --wait; \
	  $(tests) run --rm --no-deps test
