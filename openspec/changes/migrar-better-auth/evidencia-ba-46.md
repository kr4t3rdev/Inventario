# Cierre local de ba-46

Se revisó el rango `edb92e336..ee345316a`: cuatro commits, cinco archivos.
El historial original queda intacto. Esta es la decisión para reconstruir la cadena:

| Commit histórico | Decisión |
| --- | --- |
| `6826b9875` | Absorber en ba-02 la eliminación de la autorización SQL huérfana. La autorización acotada del bloqueo solo vuelve cuando se agrega su archivo real en Better Auth. |
| `e2f0014cb` | Absorber en ba-13 el ajuste de ESLint en la prueba de tipos de pago, que el candidato de Zod 4 ya contiene. No relajar la regla. |
| `e635b5f1f` | Conservar el requisito, no el test dependiente de JWT. La regresión operativa usa Better Auth con PostgreSQL y lanza ambos logins con la misma hora de aplicación. |
| `ee345316a` | Sustituido por el login operativo de Better Auth. No portar el ajuste ni el mock de emisión de JWT de sesión al candidato. |

## Verificación

- PostgreSQL 17 desechable: migraciones aplicadas desde cero y 5/5 pruebas de
  autenticación operativa y ciclo de sesión de la API móvil. Los dos logins
  simultáneos del mismo usuario producen tokens de acceso y refresh distintos,
  dos filas persistidas y vencimientos independientes. Base eliminada; no
  equivale a haber ejecutado clientes nativos.
- Candidato operativo: 23/23 pruebas focales de servicio, ruta de login y AS-03.
  Candidato reparado de Zod 4: 6/6 de tipos de pago y AS-03.
- ESLint focalizado y git diff --check correctos. Sin cambios nuevos en el
  código de producción ni en migraciones. No hubo commit ni push.
- Al reconstruir la cadena, no duplicar estos commits. Repetir las pruebas en
  la revisión final antes de publicar y ejecutar CI en sus cortes.
