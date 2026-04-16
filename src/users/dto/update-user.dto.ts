export class UpdateUserDto {
  nombre?: string;
  apellido?: string;
  email?: string;
  rut?: string;
  password?: string;
  refreshToken?: string | null;
  resetPasswordToken?: string | null;
  resetPasswordExpiresAt?: Date | null;
}
