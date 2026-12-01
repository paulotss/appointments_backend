import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { UserRole } from '@prisma/client';
import request from 'supertest';
import { RolesGuard } from '../auth/guards/roles.guard';
import { PrismaModule } from '../prisma/prisma.module';
import { PrismaService } from '../prisma/prisma.service';
import { FinancialEntriesModule } from './financial-entries.module';
import { FinancialEntriesService } from './financial-entries.service';

describe('Financial entries report route', () => {
  let app: INestApplication;
  let role: UserRole;
  const findOne = jest.fn((id: number) => ({ id }));

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [PrismaModule, FinancialEntriesModule],
      providers: [RolesGuard],
    })
      .overrideProvider(PrismaService)
      .useValue({
        financialEntry: { findMany: jest.fn().mockResolvedValue([]) },
        payable: { findMany: jest.fn().mockResolvedValue([]) },
        $transaction: jest.fn((queries: Promise<unknown>[]) =>
          Promise.all(queries),
        ),
      })
      .overrideProvider(FinancialEntriesService)
      .useValue({ findOne })
      .compile();

    app = module.createNestApplication();
    app.use((req, _res, next) => {
      req.user = { role };
      next();
    });
    app.useGlobalGuards(module.get(RolesGuard));
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');
  });

  beforeEach(() => {
    role = UserRole.ADMIN;
    findOne.mockClear();
  });

  afterAll(async () => {
    await app.close();
  });

  const reportPath = '/api/financial-entries/report';
  const period = { from: '2026-11-01', to: '2026-11-30' };

  it('routes the November report to the report service', async () => {
    const response = await request(app.getHttpServer())
      .get(reportPath)
      .query(period)
      .expect(200);

    expect(response.body).toMatchObject({
      ...period,
      receipts: [],
      expenses: [],
    });
    expect(findOne).not.toHaveBeenCalled();
  });

  it('still accepts numeric entry IDs', async () => {
    await request(app.getHttpServer())
      .get('/api/financial-entries/42')
      .expect(200, { id: 42 });

    expect(findOne).toHaveBeenCalledWith(42);
  });

  it('validates report dates', async () => {
    await request(app.getHttpServer())
      .get(reportPath)
      .query({ ...period, from: '2026-11-31' })
      .expect(400);
  });

  it('restricts the report to administrators', async () => {
    role = UserRole.RECEPTIONIST;
    await request(app.getHttpServer())
      .get(reportPath)
      .query(period)
      .expect(403);
  });
});
