# SMS — sms.iglesiahillsong.com

Enviar SMS a listas de Planning Center (PCO) con [LabsMobile](https://www.labsmobile.com). App independiente: tiene sus
propios usuarios, su base de datos y sus claves.

- **Quién lo recibe:** se lee de PCO en cada cálculo. Solo quien tenga «SMS Marketing» en Sí (pestaña Privacidad) y un
  móvil español. Quedan fuera menores, perfiles inactivos y números repetidos.
- **Antes de enviar** se ve a cuántas personas llega, cuántos SMS gasta y el saldo. En real hay que escribir el número
  de personas. Cada cálculo caduca a los 15 minutos y sirve para un solo envío.
- **Entregas:** cada envío real lleva una dirección firmada (`/api/ack/…`) a la que LabsMobile avisa por móvil. De los entregados
  se guarda solo una huella; de los fallidos, el número 30 días. No hay que configurar nada en LabsMobile.
- **{nombre}:** se cambia por el nombre de Planning Center (o la 2.ª columna del CSV) con el campo `parameters` de LabsMobile.
  Sin nombre, o con el móvil compartido, pone «familia». El total de SMS se cuenta persona a persona.
- **Horario:** de 22:00 a 8:00 un envío real a una lista pide una segunda confirmación. Un reintento nunca sale de noche por su cuenta.
- **Plantillas:** las usa todo el equipo; las edita o borra quien las creó o un administrador.
- **Copia de seguridad:** una al día en `/app/data/backups` (se guardan 14) y un botón para descargarla (administrador principal).
  Lleva móviles de bajas y contraseñas cifradas: guardarla en un sitio privado. Para restaurar: parar la app, borrar
  `app.db-wal` y `app.db-shm`, poner el archivo como `/app/data/app.db` (del usuario `node`) y arrancar.
- **Avisos:** (bajas, programados que no salen, poco saldo y saldo que faltará para lo programado, al programar y el día antes) en «Enviar» para los administradores, y por email si están `SMTP_HOST`, `SMTP_USER` y `SMTP_PASS`.
- **CSV:** en vez de una lista, un archivo de una columna con un móvil por fila (solo usuarios con todas las ciudades). Quien envía
  declara que hay permiso; se quitan los que tengan el campo en No en PCO y las bajas. Si se programa, los móviles se guardan
  hasta que sale o se cancela.
- **Corregir texto:** botón opcional. Con `AI_KEY` (de Groq, gratis; de Claude o de Mistral, de pago) lo corrige una IA, que no puede cambiar enlaces, números
  ni huecos. Sin clave, o si la IA falla, usa la API gratuita de LanguageTool. Solo se aplica lo seguro; nombres y dudas se
  avisan. El texto sale a ese servicio, y sus condiciones piden el enlace visible y no hacer peticiones automáticas.
- **Coste aproximado:** SMS × créditos por SMS a España (lo dice LabsMobile) × precio del crédito, sin IVA. El precio lo
  ajusta el administrador (0,045 € de inicio), porque depende del pack comprado.
- **Programar:** a su hora se vuelve a leer la lista y a mirar modo, saldo y tope. No sale si la web está en otro modo, si la
  lista ha crecido más de un 20 % o si ha pasado más de una hora. Si falta saldo o falla PCO, se reintenta cada 10 minutos.
  Al salir pasa al historial; si no sale, también, con el motivo. Borrarlo lo cancela. También se puede programar una prueba a un móvil (el número se guarda solo hasta que sale).
- **Borrar del historial** quita el envío y su texto; los números siguen contando para el tope diario.
- **Usuarios:** los crea el administrador, cada uno con su ciudad (o todas) y su tope de SMS al día. Ven los nombres de
  las listas, no los datos de las personas.
- **Modo SIMULADO / REAL:** empieza en SIMULADO (LabsMobile lo recibe, pero no manda ni cobra). Lo cambia el administrador.
- **Límites:** 160 caracteres por SMS; con á, í, ó, ú o emojis, 70. «Quitar tildes» las cambia al enviar.
- **Últimos envíos:** quién, cuándo, a qué lista y el texto. Los números no se guardan. «Sin respuesta» significa que se
  perdió la conexión con LabsMobile: mirar su Histórico antes de repetir.
- **Respuestas** (solo administradores): los SMS que contesta la gente, con tres botones. *Baja de SMS* pone «SMS
  Marketing» en No en PCO; *Baja completa* pasa el perfil a inactivo (sale de grupos y equipos; se puede reactivar) y
  *Ignorar* borra la respuesta. El token de PCO debe ser de alguien con permiso de Editor en People. Para recibir
  respuestas hace falta un número virtual de LabsMobile como remitente (`SMS_SENDER`) y pegar en LabsMobile la
  dirección que sale en esa página: a un remitente con nombre no se le puede contestar.

- **Página de baja** (`/b`, pública y gratis; enlace corto `is.gd/1baja`, creado en is.gd): la persona escribe su móvil y la petición sale en Respuestas. Mientras está
  pendiente no se le envía nada. El enlace solo va en el SMS si se marca «Añadir el enlace de baja».

El remitente con nombre debe estar inscrito en el registro de alias de la CNMC; si no, los operadores lo bloquean.

## Desarrollo

Node.js 22.13 o superior.

```bash
npm install
npm test        # contra Planning Center y LabsMobile simulados
npm run demo    # la app con datos de ejemplo: admin@demo.es / demo · sara@demo.es / demodemo
```

Despliegue: [`deploy/COOLIFY.md`](deploy/COOLIFY.md).
