# SMS — sms.iglesiahillsong.com

Enviar SMS a listas de Planning Center (PCO) con [LabsMobile](https://www.labsmobile.com). App independiente: tiene sus
propios usuarios, su base de datos y sus claves.

- **Quién lo recibe:** se lee de PCO en cada cálculo. Solo quien tenga «SMS Marketing» en Sí (pestaña Privacidad) y un
  móvil español. Quedan fuera menores, perfiles inactivos y números repetidos.
- **Antes de enviar** se ve a cuántas personas llega, cuántos SMS gasta y el saldo. En real hay que escribir el número
  de personas. Cada cálculo caduca a los 15 minutos y sirve para un solo envío.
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

El remitente con nombre debe estar inscrito en el registro de alias de la CNMC; si no, los operadores lo bloquean.

## Desarrollo

Node.js 22.13 o superior.

```bash
npm install
npm test        # contra Planning Center y LabsMobile simulados
npm run demo    # la app con datos de ejemplo: admin@demo.es / demo · sara@demo.es / demodemo
```

Despliegue: [`deploy/COOLIFY.md`](deploy/COOLIFY.md).
