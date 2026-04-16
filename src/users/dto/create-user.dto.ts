export class CreateUserDto {
  nombre!: string;
  apellido!: string;
  email!: string;
  rut!: string;
  password!: string;
  rutPendiente?: boolean;
  googleSub?: string | null;
  refreshToken?: string;
}
