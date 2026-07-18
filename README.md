# MEDMESH

MEDMESH is a polished, synthetic-data hackathon MVP for longitudinal medical records, medication safety, consent-aware care discovery, and coordinated follow-up. It is not an emergency service, diagnostic tool, or pharmacy/ambulance fulfilment system.

## Run locally

Use Node.js 22.5+ (the local durable SQLite runtime uses Node's built-in SQLite module).

```bash
cp .env.example .env
npm install
npm run db:migrate
npm run db:seed
npm run dev
```

Open `http://localhost:3000`. Production checks are `npm run typecheck`, `npm test`, and `npm run build`.

## Synthetic demo accounts

| Role | Email | Password |
| --- | --- | --- |
| Patient | patient@medmesh.demo | Patient@123 |
| Doctor | doctor@medmesh.demo | Doctor@123 |
| Hospital administrator | admin@medmesh.demo | Admin@123 |
| System administrator | system@medmesh.demo | System@123 |

These are development-only credentials. The synthetic clinical demo dataset remains in memory for quick reset, while audit events, location-consent events, record revisions, and completed health reviews are durably recorded in `data/medmesh.sqlite` at runtime. `npm run db:migrate` and `npm run db:seed` initialize that local runtime boundary; `prisma/schema.prisma` and `prisma/seed.ts` remain the full relational model and seed definition for a production Prisma deployment. A production deployment must run Prisma migrations against its managed database, use database-backed sessions, a secret manager, object storage, HTTPS, a durable rate limiter, and a security review.

## Demo journey

1. Sign in as the patient and select **Review my complete health**.
2. The deterministic review shows the synthetic six-month kidney trend, medicine cautions, nephrology recommendation, sources and uncertainty.
3. Open **Find healthcare**. Continue with Kochi for city-level results or allow the one-time demo GPS flow to see Haversine-sorted distances.
4. Propose then confirm a reminder. Requesting an appointment or medicine order never falsely marks it as confirmed or fulfilled.
5. Sign in as doctor to look up `MM-KOC-24001` and verify the pending extracted record. Hospital administrators cannot verify or prescribe.

## Providers and safety

`DemoKochiGeo`, `DemoPlaces`, `DemoDocumentExtractor`, `DemoNotificationProvider`, `DemoCalendarProvider`, and `DemoLlmProvider` are adapters with synthetic data. They do not imply live availability, OCR accuracy, clinical AI, blood stock, dispatch, booking, external notification delivery, or pharmacy fulfilment. The application never sends health history to the places adapter and keeps location consent separate from medical records.

All clinical generated text displays source/uncertainty; deterministic code owns authorization, provenance, thresholds, duplicate/allergy checks, reminders and distance. Medical warning: **Do not stop or change this medication yourself. Contact your doctor or pharmacist.**

## MCP handoff (not implemented)

There is intentionally no NitroStack/MCP server, decorator, transport, resource, or client in this repository. The future connector should use the stable REST endpoints in [`nitrostack-handoff/openapi.yaml`](nitrostack-handoff/openapi.yaml) and contract catalog in [`nitrostack-handoff/tool-contracts.json`](nitrostack-handoff/tool-contracts.json), following [`nitrostack-handoff/README.md`](nitrostack-handoff/README.md). It must authenticate as the calling user, pass correlation IDs, honor role/patient/consent checks, and call the same backend services rather than reimplementing clinical logic.
