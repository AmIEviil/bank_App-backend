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
import { DataSourcesService } from './data-sources.service';
import { CreateDataSourceDto } from './dto/create-data-source.dto';
import { UpdateDataSourceDto } from './dto/update-data-source.dto';
import {
  JwtAuthGuard,
  type JwtUserPayload,
} from 'src/security/guards/jwt-auth.guard';

interface AuthenticatedRequest {
  user: JwtUserPayload;
}

@Controller('data-sources')
@UseGuards(JwtAuthGuard)
export class DataSourcesController {
  constructor(private readonly dataSourcesService: DataSourcesService) {}

  @Post()
  create(@Body() dto: CreateDataSourceDto) {
    return this.dataSourcesService.create(dto);
  }

  @Get('me')
  findForCurrentUser(@Req() req: AuthenticatedRequest) {
    return this.dataSourcesService.findByUserId(req.user.sub);
  }

  @Get()
  findAll() {
    return this.dataSourcesService.findAll();
  }

  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.dataSourcesService.findOne(id);
  }

  @Patch(':id')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateDataSourceDto,
  ) {
    return this.dataSourcesService.update(id, dto);
  }

  @Delete(':id')
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.dataSourcesService.remove(id);
  }
}
