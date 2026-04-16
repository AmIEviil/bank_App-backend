import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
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

interface AuthenticatedRequest {
  user: JwtUserPayload & { id?: number };
}

@Controller('transactions')
@UseGuards(JwtAuthGuard)
export class TransactionsController {
  constructor(private readonly transactionsService: TransactionsService) {}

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
  getMetricsForCurrentUser(@Req() request: AuthenticatedRequest) {
    return this.transactionsService.getMetricsByAuthUser(request.user);
  }

  @Get('me/resumen')
  getResumenForCurrentUser(@Req() request: AuthenticatedRequest) {
    return this.transactionsService.getResumenByAuthUser(request.user);
  }

  @Get('me/credit-card/overview')
  getCreditCardOverviewForCurrentUser(@Req() request: AuthenticatedRequest) {
    return this.transactionsService.getCreditCardOverviewByAuthUser(request.user);
  }

  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.transactionsService.findOne(id);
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
