import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { TransactionsService } from './transactions.service';
import { CreateTransactionDto } from './dto/create-transaction.dto';
import { UpdateTransactionDto } from './dto/update-transaction.dto';
import {
  JwtAuthGuard,
  type JwtUserPayload,
} from 'src/security/guards/jwt-auth.guard';
import { CreditCardConciliacionService } from './credit-card/credit-card-conciliacion.service';
import type { ProjectionHorizonInput } from './credit-card/credit-card-projection.service';

interface AuthenticatedRequest {
  user: JwtUserPayload & { id?: number };
}

@Controller('transactions')
@UseGuards(JwtAuthGuard)
export class TransactionsController {
  constructor(
    private readonly transactionsService: TransactionsService,
    private readonly conciliacionService: CreditCardConciliacionService,
  ) {}

  @Post('bulk-categorize-ai')
  bulkCategorizeWithAi() {
    return this.transactionsService.bulkCategorizeWithAi();
  }

  @Post()
  create(@Body() dto: CreateTransactionDto) {
    return this.transactionsService.create(dto);
  }

  @Get()
  findAll() {
    return this.transactionsService.findAll();
  }

  @Get('me')
  findAllForCurrentUser(@Req() request: AuthenticatedRequest) {
    return this.transactionsService.findAllByAuthUser(request.user);
  }

  @Get('me/metrics')
  getMetricsForCurrentUser(
    @Req() request: AuthenticatedRequest,
    @Query('month') month?: string,
  ) {
    return this.transactionsService.getMetricsByAuthUser(request.user, month);
  }

  @Get('me/resumen')
  getResumenForCurrentUser(
    @Req() request: AuthenticatedRequest,
    @Query('month') month?: string,
  ) {
    return this.transactionsService.getResumenByAuthUser(request.user, month);
  }

  @Get('me/credit-card/overview')
  getCreditCardOverviewForCurrentUser(@Req() request: AuthenticatedRequest) {
    return this.transactionsService.getCreditCardOverviewByAuthUser(
      request.user,
    );
  }

  @Get('me/credit-card/projection')
  getCreditCardProjectionForCurrentUser(
    @Req() request: AuthenticatedRequest,
    @Query('months') months?: string,
  ) {
    return this.transactionsService.getCreditCardProjectionByAuthUser(
      request.user,
      this.parseProjectionHorizon(months),
    );
  }

  @Get('me/credit-card/conciliacion')
  getCreditCardConciliacionForCurrentUser(
    @Req() request: AuthenticatedRequest,
    @Query('mes') mes?: string,
  ) {
    return this.conciliacionService.getConciliacion(
      request.user.id ?? request.user.sub,
      mes,
    );
  }

  @Get('me/credit-card/projection/accuracy')
  getCreditCardProjectionAccuracyForCurrentUser(
    @Req() request: AuthenticatedRequest,
  ) {
    return this.transactionsService.getCreditCardProjectionAccuracyByAuthUser(
      request.user,
    );
  }

  /** `?months=auto` = horizonte hasta liquidar el último compromiso. */
  private parseProjectionHorizon(
    months?: string,
  ): ProjectionHorizonInput | undefined {
    if (!months) {
      return undefined;
    }
    if (months.toLowerCase() === 'auto') {
      return 'auto';
    }

    const parsed = Number(months);
    return Number.isFinite(parsed) ? parsed : undefined;
  }

  @Get('uncategorized')
  findUncategorized() {
    return this.transactionsService.findUncategorized();
  }

  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.transactionsService.findOne(id);
  }

  @Patch(':id/categorize-ai')
  categorizeWithAi(@Param('id', ParseIntPipe) id: number) {
    return this.transactionsService.categorizeWithAi(id);
  }

  @Patch(':id')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateTransactionDto,
  ) {
    return this.transactionsService.update(id, dto);
  }

  @Delete(':id')
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.transactionsService.remove(id);
  }
}
