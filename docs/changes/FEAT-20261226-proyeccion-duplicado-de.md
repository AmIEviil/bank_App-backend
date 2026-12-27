# FEAT-20261226-proyeccion-duplicado-de

## Summary
- **Goal**: El frontend necesita saber qué cobro del banco cubre un cargo anotado, para mostrarlos en una sola fila.
- **Scope**: [FULL-STACK]
- **Risks and mitigation**: Toca la detección de duplicados. El criterio es el mismo (vínculo por monto y cuotas, o mismo nombre y cuotas); solo se devuelve además la identidad del cobro.

## Modified files
- `src/transactions/credit-card/credit-card.types.ts` — Campo `duplicadoDe`.
- `src/transactions/credit-card/credit-card-projection.builders.ts` — `findCargosVinculados` devuelve cargo -> `planKey[]` e incluye el calce por nombre, que antes se pasaba aparte como `crawlerKeys`.
- `credit-card-projection.service.ts`, `credit-card-conciliacion.service.ts`, `ciclos-facturacion.service.ts` — Se quita el parámetro `crawlerKeys`.
- `credit-card-conciliacion.spec.ts`, `credit-card-projection.spec.ts` — Caso nuevo y firma actualizada.

## Contract changes
- **DTO modificado**: `ProjectionMovement.duplicadoDe: string[]` (vacío si no es duplicado).
- **Breaking changes**: None

## Manual steps
1) `yarn test --testPathPattern=credit-card` — Verificar los casos de duplicados.

## Manual validation
- **Happy path**: el total de cada mes proyectado es igual al de antes del cambio.
- **Edge case**: un cargo sin cobro equivalente devuelve `duplicado: false` y `duplicadoDe: []`.

## Notes / Rollback
- DB schema changes: None
- Rollback: revertir el commit.
