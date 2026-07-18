-- MEDMESH local SQLite bootstrap. Prisma schema is the source of truth for future migrations.
CREATE TABLE IF NOT EXISTS "User" ("id" TEXT PRIMARY KEY NOT NULL, "email" TEXT NOT NULL UNIQUE, "passwordHash" TEXT NOT NULL, "role" TEXT NOT NULL, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS "Patient" ("id" TEXT PRIMARY KEY NOT NULL, "userId" TEXT NOT NULL UNIQUE, "registrationNumber" TEXT NOT NULL UNIQUE, "profile" JSON NOT NULL, "sensitivePinHash" TEXT);
CREATE TABLE IF NOT EXISTS "MedicalRecord" ("id" TEXT PRIMARY KEY NOT NULL, "patientId" TEXT NOT NULL, "state" TEXT NOT NULL, "type" TEXT NOT NULL, "occurredAt" DATETIME NOT NULL, "payload" JSON NOT NULL);
CREATE TABLE IF NOT EXISTS "AuditEvent" ("id" TEXT PRIMARY KEY NOT NULL, "actorId" TEXT, "action" TEXT NOT NULL, "correlationId" TEXT NOT NULL, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP);
