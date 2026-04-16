import {
  Body,
  Controller,
  Get,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthService } from 'src/auth/auth.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { Public } from './decorators/public.decorator';
import {
  JwtAuthGuard,
  type JwtUserPayload,
} from 'src/security/guards/jwt-auth.guard';

interface AuthenticatedRequest {
  user: JwtUserPayload & { id?: number };
}

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('register')
  register(@Body() dto: RegisterDto) {
    return this.authService.register(dto);
  }

  @Post('login')
  login(@Body() dto: LoginDto) {
    return this.authService.login(dto);
  }

  @Public()
  @Get('google/url')
  getGoogleAuthUrl(@Query('state') state?: string) {
    return this.authService.getGoogleAuthUrl(state);
  }

  @Public()
  @Post('google/exchange')
  exchangeGoogleCode(@Body('code') code: string) {
    return this.authService.exchangeGoogleCode(code);
  }

  @UseGuards(JwtAuthGuard)
  @Post('google/link/url')
  getGoogleLinkAuthUrl(
    @Req() request: AuthenticatedRequest,
    @Body('state') state?: string,
  ) {
    return this.authService.getGoogleLinkAuthUrl(request.user, state);
  }

  @UseGuards(JwtAuthGuard)
  @Post('google/link/exchange')
  linkGoogleAccount(
    @Req() request: AuthenticatedRequest,
    @Body('code') code: string,
  ) {
    return this.authService.linkGoogleAccount(request.user, code);
  }

  @UseGuards(JwtAuthGuard)
  @Post('google/complete-rut')
  completeGoogleRut(
    @Req() request: AuthenticatedRequest,
    @Body('rut') rut: string,
  ) {
    return this.authService.completeGoogleRut(request.user, rut);
  }

  @Post('forgot-password')
  forgotPassword(@Body() dto: ForgotPasswordDto) {
    return this.authService.forgotPassword(dto);
  }

  @Post('reset-password')
  resetPassword(@Body() dto: ResetPasswordDto) {
    return this.authService.resetPassword(dto);
  }
}
