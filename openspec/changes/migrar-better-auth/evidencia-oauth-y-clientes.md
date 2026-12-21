# Better Auth: OAuth y clientes móviles

Candidato backend: `dfa2a3928` más el parche local de autenticación operativa.
Cliente `tcp-mobile`: `4bafdf2d88960b57b4f3878fa7d6ccb6903b7611`.
No se publicó ni se integró el candidato. Sin datos de producción.

| Área | Evidencia | Alcance pendiente |
| --- | --- | --- |
| Google OAuth | 13/13 pruebas de authorize y callback: estado, PKCE, correo verificado, onboarding y creación de sesión en los casos permitidos. El backend local devuelve 503 sin configuración de Google. | En staging aislado y con un cliente OAuth de pruebas, completar consentimiento, callback, sesión persistida, acceso protegido y cierre; comprobar usuario existente y onboarding nuevo. No copiar secretos al repositorio ni a los resultados. |
| Android | 20/20 pruebas de la capa de sesión compartida de Expo. La revisión no contiene una app Android nativa; el SDK Kotlin del backend no es una app. ADB no encontró dispositivos y esta instalación del SDK no tiene un emulador ejecutable con imagen de sistema. | Localizar la rama de la app Android nativa, o distinguirla explícitamente de la compilación Android de Expo. Ejecutar el cliente correspondiente en dispositivo o emulador con staging de prueba. |

Se mantienen aparte los hallazgos ba-02/06/13/44/45/46 y la validación
conjunta con los PR #610–612.

## HTTP Mobile v1 con PostgreSQL desechable

`login` 200 con token opaco, `me` 200, `refresh` 200 con
rotación confirmada, `logout` 200 y renovación posterior 401.
Se usó una cuenta sintética y se aplicaron las migraciones del candidato en
PostgreSQL 17, no en staging compartido ni producción. Esta prueba de API no
acredita por sí sola que los clientes nativos estén validados.

## iOS nativo

En iOS 27.2, el proyecto Swift avanzó por compilación, pero XCTest no
completó la suite focal: el proceso del simulador terminó con
`NSMachErrorDomain Code=-308 ((ipc/mig) server died)` al lanzar la app.
El segundo intento, desde una copia aislada con una prueba Swift HTTP
de login, restauración, rotación y logout, no dio un resultado verificable.
No se declara validación nativa ni fallo de autenticación de la app.
