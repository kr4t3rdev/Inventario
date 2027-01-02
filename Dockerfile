# Builder
FROM node:22 AS builder
WORKDIR /app

# Instalar dependencias del sistema necesarias para Prisma y compilación
RUN apt-get update && apt-get install -y \
    openssl \
    libssl-dev \
    python3 \
    make \
    g++ \
    && rm -rf /var/lib/apt/lists/*

# Instalar PNPM primero
RUN corepack enable && corepack prepare pnpm@10.22.0 --activate

# Copiar solo archivos de dependencias primero (mejor caching)
COPY package.json pnpm-lock.yaml ./
COPY prisma ./prisma/
COPY prisma.config.ts ./prisma.config.ts
COPY scripts/ci/prisma-preflight.mjs ./scripts/ci/

# Instalar dependencias
RUN export DATABASE_URL=postgresql://test:test@127.0.0.1:5114/tcp_test_ci && (pnpm install --frozen-lockfile --prefer-offline || \
    (sleep 5 && pnpm install --frozen-lockfile --prefer-offline) || \
    (sleep 10 && pnpm install --frozen-lockfile))

# Copiar código fuente
COPY . .

# El builder no recibe credenciales de servicio. La URL local solo permite generar el cliente.
RUN DATABASE_URL=postgresql://test:test@127.0.0.1:5114/tcp_test_ci pnpm run prisma:generate

# Build con variables de entorno para estabilidad
ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_OPTIONS="--max-http-header-size=80000 --dns-result-order=ipv4first"
# Las credenciales de servicio se inyectan únicamente al arrancar el contenedor.
RUN DATABASE_URL=postgresql://test:test@127.0.0.1:5114/tcp_test_ci \
    JWT_SECRET="$(openssl rand -hex 32)" \
    REFRESH_JWT_SECRET="$(openssl rand -hex 32)" \
    pnpm build

# Runtime
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production

# Instalar dependencias del sistema necesarias para Prisma y pnpm
RUN apt-get update && apt-get install -y \
    openssl \
    libssl-dev \
    curl \
    ca-certificates \
    age \
    && rm -rf /var/lib/apt/lists/*
RUN age --version

# PostgreSQL 17 client only; signed upstream packages, no separate database service.
RUN install -d /usr/share/postgresql-common/pgdg \
    && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc \
        -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc \
    && . /etc/os-release \
    && printf 'deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt %s-pgdg main\n' "$VERSION_CODENAME" > /etc/apt/sources.list.d/pgdg.list \
    && apt-get update && apt-get install -y --no-install-recommends postgresql-client-17 \
    && rm -rf /var/lib/apt/lists/* \
    && /usr/lib/postgresql/17/bin/pg_dump --version | grep -E '^pg_dump \(PostgreSQL\) 17\.'

# Habilitar pnpm via corepack (necesario para `prisma migrate deploy` en runtime)
RUN corepack enable && corepack prepare pnpm@10.22.0 --activate

# Copiar standalone build como base
COPY --from=builder /app/.next/standalone /app

# Copiar archivos estáticos a la ubicación correcta dentro de standalone
COPY --from=builder /app/.next/static /app/.next/static

# Copiar archivos públicos
COPY --from=builder /app/public /app/public

# Copiar schema Prisma para usar en runtime
COPY --from=builder /app/prisma /app/prisma
COPY --from=builder /app/prisma.config.ts /app/prisma.config.ts

# Copiar scripts de migración
COPY --from=builder /app/scripts /app/scripts

# Copiar el cliente Prisma generado (output en src/generated/prisma según schema)
COPY --from=builder /app/src/generated/prisma /app/src/generated/prisma

# Instalar dependencias (incluye el CLI de Prisma y todas sus deps transitivas).
# Necesario para `prisma migrate deploy` en runtime.
# El cliente ya fue generado en el builder stage.
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --prefer-offline --ignore-scripts || \
    (sleep 5 && pnpm install --frozen-lockfile --prefer-offline --ignore-scripts) || \
    (sleep 10 && pnpm install --frozen-lockfile --ignore-scripts)

# Copiar script de inicio (aplica migraciones antes de levantar el server)
COPY start.sh /app/start.sh
RUN chmod +x /app/start.sh

EXPOSE 8080
ENV HOSTNAME="0.0.0.0"
CMD ["/app/start.sh"]
