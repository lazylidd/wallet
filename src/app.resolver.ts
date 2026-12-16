import { Args, Info, Int, Mutation, Query, Resolver } from '@nestjs/graphql';
import {
  assertObjectType,
  type GraphQLResolveInfo,
  type FieldNode,
} from 'graphql';
import { collectSubfields } from 'graphql/execution/collectFields.js';
import { PaymentsService } from './payments.service.js';
import { WalletService } from './wallet.service.js';
import { Transaction, User } from './wallet.types.js';

// Collect by schema name so aliases, fragments and @skip/@include work alike.
function fields(
  info: GraphQLResolveInfo,
  type: string,
  nodes: readonly FieldNode[],
) {
  const { schema, fragments, variableValues } = info;
  const fields = collectSubfields(
    schema,
    fragments,
    variableValues,
    assertObjectType(schema.getType(type)),
    nodes,
  );
  return [...fields.values()].flat();
}

@Resolver()
export class AppResolver {
  constructor(
    private readonly wallet: WalletService,
    private readonly payments: PaymentsService,
  ) {}

  @Query(() => User, { nullable: true })
  user(@Args('name') name: string, @Info() info: GraphQLResolveInfo) {
    const selected = fields(info, 'User', info.fieldNodes);
    const accounts = selected.filter(
      (field) => field.name.value === 'accounts',
    );
    return this.wallet.user(name, {
      accounts: accounts.length > 0,
      history: fields(info, 'Account', accounts).some(
        (field) => field.name.value === 'transactions',
      ),
      stats: selected.some((field) => field.name.value === 'monthlyStats'),
    });
  }

  @Mutation(() => Transaction)
  deposit(
    @Args('accountId', { type: () => Int }) accountId: number,
    @Args('amount') amount: string,
    @Args('key') key: string,
  ) {
    return this.pay(null, accountId, amount, key);
  }

  @Mutation(() => Transaction)
  withdraw(
    @Args('accountId', { type: () => Int }) accountId: number,
    @Args('amount') amount: string,
    @Args('key') key: string,
  ) {
    return this.pay(accountId, null, amount, key);
  }

  @Mutation(() => Transaction)
  transfer(
    @Args('from', { type: () => Int }) from: number,
    @Args('to', { type: () => Int }) to: number,
    @Args('amount') amount: string,
    @Args('key') key: string,
  ) {
    return this.pay(from, to, amount, key);
  }

  private async pay(
    from: number | null,
    to: number | null,
    amount: string,
    key: string,
  ): Promise<Transaction> {
    const tx = await this.payments.execute({ from, to, amount, key });
    return {
      id: tx.id,
      status: tx.status,
      amount: tx.amount.toFixed(2),
      createdAt: tx.createdAt,
    };
  }
}
