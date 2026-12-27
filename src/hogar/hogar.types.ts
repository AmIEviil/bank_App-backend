import { OperationType } from 'src/common/enums/operation-type.enum';
import { EstadoCuenta } from './entities/cuenta-hogar.entity';
import { OtroIngreso } from './entities/hogar-mes-config.entity';
import { OrigenTarjeta, SemanaCasa } from './hogar.calculos';

export interface MovimientoHogar {
  id: number;
  descripcion: string;
  monto: number;
  tipoOperacion: OperationType;
  fecha: string;
}

export interface PersonaUsoLibre {
  index: number;
  nombre: string;
  presupuesto: number;
  movimientos: MovimientoHogar[];
  totalGastado: number;
  disponible: number;
}

export interface HogarResumen {
  mes: string;
  presupuesto: {
    sueldo: number;
    abonoKim: number;
    otrosIngresos: OtroIngreso[];
    total: number;
  };
  config: {
    ahorroPorcentaje: number;
    personasCount: number;
    personasNombres: string[];
    gastosSemanalesMonto: number | null;
    gastosSemanalesSemanas: number | null;
    ingresoManual: number | null;
    otrosIngresos: OtroIngreso[];
    tarjetaManual: number | null;
    tarjetaInternacional: number | null;
  };
  /** Nacional + internacional: lo que descuenta la cascada. */
  montoTarjeta: number;
  tarjeta: {
    nacional: number;
    internacional: number;
    origen: OrigenTarjeta;
  };
  cuentas: Array<{
    id: number;
    nombre: string;
    monto: number;
    fechaVencimiento: string | null;
    estado: EstadoCuenta;
    orden: number;
  }>;
  /** true = vienen de un mes anterior; hay que copiarlas para editarlas. */
  cuentasHeredadas: boolean;
  totalCuentas: number;
  retiros: Array<{
    id: number;
    reservaId: number;
    reservaNombre: string;
    montoRetiro: number;
    descripcion: string | null;
  }>;
  totalReservas: number;
  ahorro: number;
  totalGastosSemanales: number;
  usoLibreTotal: number;
  usoLibrePorPersona: number;
  personas: PersonaUsoLibre[];
  casa: { semanas: SemanaCasa[]; movimientos: MovimientoHogar[] };
}
