# WebstudioSMS API

Node.js + Express 5 + TypeScript + Prisma 7 (PostgreSQL driver adapter `@prisma/adapter-pg`) + Zod 4.

## Folder structure

```
webstudiosms-api/
├── prisma/
│   ├── schema.prisma        # DB models
│   ├── seed.ts              # Seed script
│   └── migrations/          # Created by `npm run db:migrate`
├── prisma.config.ts         # Prisma CLI config (schema path, DATABASE_URL, seed)
├── src/
│   ├── config/env.ts        # Zod-validated environment variables
│   ├── lib/prisma.ts        # PrismaClient singleton using PrismaPg adapter
│   ├── middlewares/         # validate (Zod), error-handler, not-found
│   ├── modules/             # Feature modules
│   │   ├── health/          #   health.routes.ts
│   │   └── user/            #   user.schema / service / controller / routes
│   ├── routes/index.ts      # Mounts all module routers under /api/v1
│   ├── types/               # Global type augmentations
│   ├── utils/               # ApiError, response helpers
│   ├── generated/prisma/    # Generated Prisma client (git-ignored)
│   ├── app.ts               # Express app setup
│   └── server.ts            # HTTP server + graceful shutdown
├── docker-compose.yml       # Local PostgreSQL
└── .env.example
```

## Getting started

```bash
cp .env.example .env          # adjust DATABASE_URL if needed
docker compose up -d          # start PostgreSQL (or use your own)
npm install                   # also runs prisma generate
npm run db:migrate -- --name init
npm run db:seed
npm run dev
```

API: `http://localhost:5000/api/v1`

| Method | Path              | Description               |
|--------|-------------------|---------------------------|
| GET    | /health           | API + DB health           |
| GET    | /users            | List (`page`, `limit`, `search`) |
| GET    | /users/:id        | Get one                   |
| POST   | /users            | Create                    |
| PATCH  | /users/:id        | Update                    |
| DELETE | /users/:id        | Delete                    |

## Scripts

| Script | Purpose |
|---|---|
| `npm run dev` | Dev server with hot reload (tsx) |
| `npm run build` / `npm start` | Compile to `dist/` and run |
| `npm run typecheck` | Type check only |
| `npm run db:generate` | Regenerate Prisma client |
| `npm run db:migrate` | Create/apply migrations (dev) |
| `npm run db:deploy` | Apply migrations (prod) |
| `npm run db:studio` | Prisma Studio |
| `npm run db:seed` | Seed data |

## Adding a module

Create `src/modules/<name>/` with `<name>.schema.ts` (Zod), `<name>.service.ts` (Prisma logic),
`<name>.controller.ts`, `<name>.routes.ts`, then mount it in `src/routes/index.ts`.
Express 5 forwards async errors automatically, so throw `ApiError` from services.
