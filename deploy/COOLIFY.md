# Despliegue en Coolify — sms.iglesiahillsong.com

1. **DNS** de `iglesiahillsong.com`: registro **A**, nombre `sms`, la IP del servidor de Coolify (`76.13.150.244`).
2. **Coolify** → New Resource → Private Repository (GitHub App) → `sms`, rama `main`.
   - Build pack: **Dockerfile** · Puerto: **3000** · Dominio: `https://sms.iglesiahillsong.com` · Health check: `/healthz`
3. **Persistent Storage** → Volume con destino `/app/data`. Sin él, en cada despliegue se pierden los usuarios y el registro.
4. **Variables de entorno** (solo en Coolify, nunca en Git):

   | Variable | Valor |
   |---|---|
   | `ADMIN_EMAIL` | el email del administrador |
   | `ADMIN_PASSWORD` | una contraseña larga, solo para esta web |
   | `PCO_APP_ID`, `PCO_SECRET` | token de Planning Center («SMS») |
   | `LABS_USER`, `LABS_TOKEN` | correo y token de API de LabsMobile |

5. **Deploy** y comprobar `https://sms.iglesiahillsong.com/healthz` → `{"ok":true}`.
6. Entrar, pulsar *Calcular* en modo SIMULADO y crear los usuarios.

`NODE_ENV=production` ya va en el Dockerfile, y la clave de las sesiones se crea sola y se guarda en el volumen.

Una sola instancia: los cálculos se guardan en memoria.
