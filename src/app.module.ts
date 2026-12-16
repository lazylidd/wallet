import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { ApolloDriver, type ApolloDriverConfig } from '@nestjs/apollo';
import { Controller, Get, Module } from '@nestjs/common';
import { GraphQLModule } from '@nestjs/graphql';
import { GraphQLError } from 'graphql';
import { AppResolver } from './app.resolver.js';
import { PaymentsService } from './payments.service.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { PrismaService } from './prisma/prisma.service.js';
import { WalletService } from './wallet.service.js';

@Controller()
class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('health')
  async health() {
    await this.prisma.$queryRaw`SELECT 1 FROM accounts LIMIT 1`;
    return { status: 'ok' };
  }
}

function context({ req }: { req: IncomingMessage }) {
  const key = process.env.WALLET_API_KEY;
  if (key) {
    const expected = Buffer.from('Bearer ' + key);
    const token = Buffer.from(req.headers.authorization ?? '');
    if (token.length !== expected.length || !timingSafeEqual(token, expected)) {
      throw new GraphQLError('Authentication required.', {
        extensions: { code: 'UNAUTHENTICATED', http: { status: 401 } },
      });
    }
  }
  return { req };
}

@Module({
  imports: [
    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: ApolloDriver,
      autoSchemaFile: true,
      graphiql: false,
      includeStacktraceInErrorResponses: false,
      maxRecursiveSelections: 200,
      parseOptions: { maxTokens: 2000 },
      context,
      formatError(error) {
        if (error.extensions?.code === 'INTERNAL_SERVER_ERROR') {
          return {
            message: 'Internal server error.',
            extensions: { code: 'INTERNAL_SERVER_ERROR' },
          };
        }
        return error;
      },
    }),
    PrismaModule,
  ],
  controllers: [HealthController],
  providers: [AppResolver, WalletService, PaymentsService],
})
export class AppModule {}
