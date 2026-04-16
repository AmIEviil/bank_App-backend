export class UpdateUserDto {
  nombre?: string;
  apellido?: string;
  email?: string;
  rut?: string;
  rutPendiente?: boolean;
  googleSub?: string | null;
  password?: string;
  refreshToken?: string | null;
  resetPasswordToken?: string | null;
  resetPasswordExpiresAt?: Date | null;
}
