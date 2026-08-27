export class ReservaItemDto {
  nombre!: string;
  monto!: number;
}

export class SaveReservesDto {
  userId!: number;
  email!: string;
  reservas!: ReservaItemDto[];
}
