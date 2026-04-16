export class CreateUserDto {
  nombre!: string;
  apellido!: string;
  email!: string;
  rut!: string;
  password!: string;
  refreshToken?: string;
}
