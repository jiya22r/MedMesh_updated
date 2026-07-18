import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import bcrypt from 'bcryptjs';
import { AccountStatus, Role as PrismaRole, VerificationState, type MedicalRecord, type Prisma } from '@prisma/client';
import { NextResponse } from 'next/server';
import {
  accountStatusSchema,
  appointmentSchema,
  appointmentStatusSchema,
  correctionRequestSchema,
  departmentSchema,
  documentMetadataSchema,
  hospitalSchema,
  locationConsentSchema,
  loginSchema,
  manualCitySchema,
  medicineOrderSchema,
  preciseLocationSchema,
  prescriptionSchema,
  profileSchema,
  recordSchema,
  registerSchema,
  reminderSchema,
  reportAnalysisSchema,
  staffMembershipSchema,
  type ApiEnvelope,
  type Role,
  type SessionUser,
} from './domain';
import { demoCalendar, demoDocumentAnalysis, localStorageProvider } from './providers';
import { prisma } from './prisma';
import {
  demoGeo,
  facilityRows,
  HealthReviewOrchestrator,
  MedicationSafetyService,
  reportExplanation,
  SpecialistRecommendationService,
} from './services';
import { haversineKm } from './providers';

const SESSION_COOKIE = 'medmesh_session';
const SESSION_HOURS = 8;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

const correlation = () => crypto.randomUUID();
const ok = <T,>(data: T, correlationId = correlation()) =>
  NextResponse.json({ ok: true, data, correlationId } satisfies ApiEnvelope<T>);
const fail = (code: string, message: string, status = 400, details?: unknown, correlationId = correlation()) =>
  NextResponse.json({ ok: false, error: { code, message, details, correlationId } } satisfies ApiEnvelope<never>, { status });
const json = async (request: Request) => {
  try { return await request.json(); } catch { return {}; }
};
const validation = <T,>(
  schema: { safeParse: (value: unknown) => { success: boolean; data?: T; error?: { flatten: () => unknown } } },
  body: unknown,
): { data: T; error: unknown | null } => {
  const result = schema.safeParse(body);
  return result.success
    ? { data: result.data!, error: null }
    : { data: undefined as T, error: result.error?.flatten() ?? 'Invalid request' };
};
const parseJson = <T,>(value: string, fallback: T): T => {
  try { return JSON.parse(value) as T; } catch { return fallback; }
};

const tokenFrom = (request: Request) => {
  const bearer = request.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (bearer) return bearer;
  const cookie = request.headers.get('cookie')?.split(';').map(item => item.trim()).find(item => item.startsWith(`${SESSION_COOKIE}=`));
  return cookie ? decodeURIComponent(cookie.slice(SESSION_COOKIE.length + 1)) : undefined;
};

const sessionUser = (user: {
  id: string;
  email: string;
  name: string;
  role: PrismaRole;
  patient: { id: string } | null;
  memberships: Array<{ hospitalId: string }>;
}): SessionUser => ({
  id: user.id,
  email: user.email,
  name: user.name,
  role: user.role as Role,
  ...(user.patient ? { patientId: user.patient.id } : {}),
  ...(user.memberships[0] ? { hospitalId: user.memberships[0].hospitalId } : {}),
});

const current = async (request: Request): Promise<SessionUser | undefined> => {
  const token = tokenFrom(request);
  if (!token) return undefined;
  const session = await prisma.session.findUnique({
    where: { id: token },
    include: {
      user: {
        include: {
          patient: { select: { id: true } },
          memberships: { where: { active: true }, select: { hospitalId: true }, orderBy: { id: 'asc' } },
        },
      },
    },
  });
  if (!session || session.revokedAt || session.expiresAt <= new Date() || session.user.status !== AccountStatus.ACTIVE) return undefined;
  return sessionUser(session.user);
};

const allow = async (request: Request, roles: Role[]) => {
  const user = await current(request);
  return user && roles.includes(user.role) ? user : undefined;
};

const audit = async (action: string, actorId: string | undefined, correlationId: string, metadata: Record<string, unknown> = {}) => {
  await prisma.auditEvent.create({
    data: { id: crypto.randomUUID(), action, actorId, correlationId, metadata: JSON.stringify(metadata) },
  });
};

const trustedProxyHops = () => {
  if (process.env.TRUST_PROXY !== 'true' && !process.env.TRUST_PROXY_HOPS) return 0;
  const hops = Number(process.env.TRUST_PROXY_HOPS ?? '1');
  return Number.isInteger(hops) && hops > 0 && hops <= 5 ? hops : 0;
};

export const resolveClientIp = (request: Request): string | undefined => {
  const hops = trustedProxyHops();
  if (!hops) return undefined;
  const chain = (request.headers.get('x-forwarded-for') ?? '')
    .split(',')
    .map(item => item.trim())
    .filter(item => isIP(item) !== 0);
  if (chain.length >= hops) return chain[chain.length - hops];
  const realIp = request.headers.get('x-real-ip')?.trim();
  return realIp && isIP(realIp) ? realIp : undefined;
};

const authFingerprint = (request: Request) =>
  createHash('sha256')
    .update(`${resolveClientIp(request) ?? 'unresolved'}|${request.headers.get('user-agent') ?? 'anonymous'}`)
    .digest('hex');

const rateCounter = async (request: Request) => {
  const fingerprint = authFingerprint(request);
  const counter = await prisma.loginAttemptCounter.findUnique({ where: { fingerprint } });
  if (counter && counter.resetAt <= new Date()) {
    await prisma.loginAttemptCounter.delete({ where: { fingerprint } });
    return { fingerprint, limited: false };
  }
  return { fingerprint, limited: Boolean(counter && counter.count >= 5) };
};

const recordFailedLogin = async (fingerprint: string) => {
  const now = new Date();
  const resetAt = new Date(now.getTime() + 10 * 60_000);
  const existing = await prisma.loginAttemptCounter.findUnique({ where: { fingerprint } });
  if (!existing || existing.resetAt <= now) {
    await prisma.loginAttemptCounter.upsert({
      where: { fingerprint },
      update: { count: 1, resetAt },
      create: { fingerprint, count: 1, resetAt },
    });
  } else {
    await prisma.loginAttemptCounter.update({ where: { fingerprint }, data: { count: { increment: 1 } } });
  }
};

const clearFailedLogins = (fingerprint: string) =>
  prisma.loginAttemptCounter.deleteMany({ where: { fingerprint } });

const patientProfile = (patient: {
  id: string; registrationNumber: string; fullName: string; dob: Date | null; sex: string; bloodGroup: string;
  city: string; address: string; occupation: string; emergencyContact: string; accessibilityNeeds: string;
  communicationPreference: string; allergiesJson: string; conditionsJson: string; sensitivePinHash: string | null;
}) => ({
  id: patient.id,
  registrationNumber: patient.registrationNumber,
  fullName: patient.fullName,
  dob: patient.dob?.toISOString().slice(0, 10) ?? '',
  sex: patient.sex,
  bloodGroup: patient.bloodGroup,
  city: patient.city,
  address: patient.address,
  occupation: patient.occupation,
  emergencyContact: patient.emergencyContact,
  accessibilityNeeds: patient.accessibilityNeeds,
  communicationPreference: patient.communicationPreference,
  allergies: parseJson<string[]>(patient.allergiesJson, []),
  conditions: parseJson<string[]>(patient.conditionsJson, []),
  sensitiveRecordPinSet: Boolean(patient.sensitivePinHash),
});

const recordView = (record: MedicalRecord & {
  author: { name: string } | null;
  hospital: { name: string } | null;
  department: { name: string } | null;
  _count: { revisions: number };
}) => ({
  id: record.id,
  patientId: record.patientId,
  type: record.type,
  title: record.title,
  department: record.department?.name ?? 'General Medicine',
  occurredAt: record.occurredAt.toISOString(),
  state: record.state,
  summary: record.summary,
  author: record.author?.name ?? 'Unknown author',
  hospital: record.hospital?.name ?? 'Patient supplied',
  source: record.source,
  revisions: record._count.revisions,
});

const recordInclude = {
  author: { select: { name: true } },
  hospital: { select: { name: true } },
  department: { select: { name: true } },
  _count: { select: { revisions: true } },
} satisfies Prisma.MedicalRecordInclude;

const membershipsFor = (userId: string) =>
  prisma.staffMembership.findMany({ where: { userId, active: true }, include: { hospital: true, department: true } });

const staffCanAccessPatient = async (user: SessionUser, patientId: string) => {
  if (!['DOCTOR', 'HOSPITAL_ADMINISTRATOR'].includes(user.role)) return false;
  const [consent, memberships] = await Promise.all([
    prisma.patientConsent.findUnique({ where: { patientId_scope: { patientId, scope: 'CLINICAL_RECORD_ACCESS' } } }),
    membershipsFor(user.id),
  ]);
  return Boolean(consent?.granted && memberships.length);
};

const departmentByName = async (name: string) =>
  prisma.department.findUnique({ where: { name } });

const appointmentView = (appointment: {
  id: string; status: string; scheduledAt: Date | null; hospital: { name: string }; department: { name: string } | null;
}) => ({
  id: appointment.id,
  department: appointment.department?.name ?? 'General Medicine',
  hospital: appointment.hospital.name,
  at: appointment.scheduledAt?.toISOString() ?? null,
  status: appointment.status,
});

const mimeForBytes = (bytes: Uint8Array): 'application/pdf' | 'image/png' | 'image/jpeg' | undefined => {
  if (bytes.length >= 5 && new TextDecoder().decode(bytes.slice(0, 5)) === '%PDF-') return 'application/pdf';
  if (bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  return undefined;
};

const setSessionCookie = (response: NextResponse, token: string, expiresAt: Date) => {
  response.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    expires: expiresAt,
    path: '/',
  });
};

export async function dispatch(request: Request, path: string[]) {
  const method = request.method.toUpperCase();
  const key = path.join('/');
  const cid = correlation();

  if (key === 'auth/login' && method === 'POST') {
    const counter = await rateCounter(request);
    if (counter.limited) return fail('RATE_LIMITED', 'Too many failed sign-in attempts. Try again later.', 429, undefined, cid);
    const parsed = validation(loginSchema, await json(request));
    if (parsed.error) return fail('VALIDATION_ERROR', 'Invalid login request.', 422, parsed.error, cid);
    const user = await prisma.user.findUnique({
      where: { email: parsed.data.email.toLowerCase() },
      include: { patient: { select: { id: true } }, memberships: { where: { active: true }, select: { hospitalId: true }, orderBy: { id: 'asc' } } },
    });
    if (!user || user.status !== AccountStatus.ACTIVE || !await bcrypt.compare(parsed.data.password, user.passwordHash)) {
      await recordFailedLogin(counter.fingerprint);
      return fail('INVALID_CREDENTIALS', 'Email or password is incorrect.', 401, undefined, cid);
    }
    await clearFailedLogins(counter.fingerprint);
    const token = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + SESSION_HOURS * 3_600_000);
    await prisma.session.create({ data: { id: token, userId: user.id, expiresAt } });
    await audit('AUTH_LOGIN', user.id, cid);
    const response = ok({ user: sessionUser(user), token, expiresAt: expiresAt.toISOString() }, cid);
    setSessionCookie(response, token, expiresAt);
    return response;
  }

  if (key === 'auth/register' && method === 'POST') {
    const parsed = validation(registerSchema, await json(request));
    if (parsed.error) return fail('VALIDATION_ERROR', 'Invalid registration request.', 422, parsed.error, cid);
    const email = parsed.data.email.toLowerCase();
    const duplicate = await prisma.user.findUnique({ where: { email } });
    if (duplicate) return fail('EMAIL_EXISTS', 'An account with this email already exists.', 409, undefined, cid);
    const registration = await prisma.patient.findUnique({ where: { registrationNumber: parsed.data.registrationNumber } });
    if (registration) return fail('REGISTRATION_EXISTS', 'That registration number is already in use.', 409, undefined, cid);
    const userId = crypto.randomUUID();
    const patientId = crypto.randomUUID();
    const passwordHash = await bcrypt.hash(parsed.data.password, 12);
    await prisma.$transaction(async transaction => {
      await transaction.user.create({
        data: { id: userId, email, passwordHash, name: parsed.data.fullName, role: PrismaRole.PATIENT },
      });
      await transaction.patient.create({
        data: { id: patientId, userId, registrationNumber: parsed.data.registrationNumber, fullName: parsed.data.fullName },
      });
      await transaction.patientConsent.create({
        data: { id: crypto.randomUUID(), patientId, scope: 'CLINICAL_RECORD_ACCESS', granted: true },
      });
      await transaction.locationPreference.create({
        data: { id: crypto.randomUUID(), patientId, mode: 'MANUAL_CITY_REQUIRED', gpsConsent: false },
      });
    });
    await audit('PATIENT_REGISTERED', userId, cid);
    return ok({ user: { id: userId, email, name: parsed.data.fullName, role: 'PATIENT', patientId }, onboardingRequired: true }, cid);
  }

  if (key === 'auth/me' && method === 'GET') {
    const user = await current(request);
    return user ? ok({ user }, cid) : fail('UNAUTHENTICATED', 'Sign in is required.', 401, undefined, cid);
  }

  if ((key === 'auth/logout' || key === 'auth/refresh') && method === 'POST') {
    const user = await current(request);
    const oldToken = tokenFrom(request);
    if (!user || !oldToken) return fail('UNAUTHENTICATED', 'Sign in is required.', 401, undefined, cid);
    await prisma.session.updateMany({ where: { id: oldToken, userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
    if (key === 'auth/logout') {
      await audit('AUTH_LOGOUT', user.id, cid);
      const response = ok({ loggedOut: true }, cid);
      response.cookies.delete(SESSION_COOKIE);
      return response;
    }
    const token = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + SESSION_HOURS * 3_600_000);
    await prisma.session.create({ data: { id: token, userId: user.id, expiresAt } });
    const response = ok({ expiresAt: expiresAt.toISOString() }, cid);
    setSessionCookie(response, token, expiresAt);
    return response;
  }

  if (key.startsWith('patients/me')) {
    const user = await allow(request, ['PATIENT']);
    if (!user?.patientId) return fail('FORBIDDEN', 'Patient authentication is required.', 403, undefined, cid);
    const patient = await prisma.patient.findUnique({ where: { id: user.patientId } });
    if (!patient) return fail('PATIENT_PROFILE_REQUIRED', 'Complete patient onboarding before using this route.', 409, undefined, cid);

    if (key === 'patients/me' && method === 'GET') {
      const age = patient.dob ? Math.max(0, Math.floor((Date.now() - patient.dob.getTime()) / 31_557_600_000)) : null;
      return ok({ ...patientProfile(patient), age, onboardingComplete: Boolean(patient.dob && patient.city) }, cid);
    }

    if (key === 'patients/me' && method === 'PATCH') {
      const parsed = validation(profileSchema, await json(request));
      if (parsed.error) return fail('VALIDATION_ERROR', 'Invalid profile update.', 422, parsed.error, cid);
      const { sensitiveRecordPin, dob, ...fields } = parsed.data;
      const sensitivePinHash = sensitiveRecordPin ? await bcrypt.hash(sensitiveRecordPin, 12) : undefined;
      const updated = await prisma.patient.update({
        where: { id: patient.id },
        data: {
          ...fields,
          ...(fields.fullName ? { user: { update: { name: fields.fullName } } } : {}),
          ...(dob ? { dob: new Date(`${dob}T00:00:00.000Z`) } : {}),
          ...(sensitivePinHash ? { sensitivePinHash } : {}),
        },
      });
      await audit('PROFILE_UPDATED', user.id, cid, { patientId: patient.id });
      return ok(patientProfile(updated), cid);
    }

    if (key === 'patients/me/timeline' && method === 'GET') {
      const query = new URL(request.url).searchParams;
      const records = await prisma.medicalRecord.findMany({
        where: {
          patientId: patient.id,
          ...(query.get('department') ? { department: { name: query.get('department')! } } : {}),
          ...(query.get('state') ? { state: query.get('state') as VerificationState } : {}),
          ...(query.get('type') ? { type: query.get('type')! } : {}),
          ...(query.get('hospital') ? { hospital: { name: query.get('hospital')! } } : {}),
          ...(query.get('author') ? { author: { name: query.get('author')! } } : {}),
          ...(query.get('from') || query.get('to') ? {
            occurredAt: {
              ...(query.get('from') ? { gte: new Date(query.get('from')!) } : {}),
              ...(query.get('to') ? { lte: new Date(query.get('to')!) } : {}),
            },
          } : {}),
        },
        include: recordInclude,
        orderBy: { occurredAt: 'desc' },
      });
      return ok({ records: records.map(recordView), filters: Object.fromEntries(query) }, cid);
    }

    if (key === 'patients/me/medications' && method === 'GET') {
      const medications = await prisma.medication.findMany({ where: { patientId: patient.id, active: true }, orderBy: { name: 'asc' } });
      return ok({
        medications: medications.map(item => ({ ...item, next: item.nextDose })),
        safetyNotice: 'Do not stop or change this medication yourself. Contact your doctor or pharmacist.',
      }, cid);
    }

    if (key === 'patients/me/appointments' && method === 'GET') {
      const appointments = await prisma.appointment.findMany({
        where: { patientId: patient.id },
        include: { hospital: true, department: true },
        orderBy: { scheduledAt: 'asc' },
      });
      const followUps = await prisma.followUp.findMany({ where: { patientId: patient.id, status: 'OVERDUE' } });
      return ok({ appointments: appointments.map(appointmentView), overdueFollowUps: followUps }, cid);
    }

    if (key === 'patients/me/vaccinations' && method === 'GET') {
      const vaccinations = await prisma.vaccination.findMany({ where: { patientId: patient.id } });
      return ok({
        status: vaccinations.some(item => !item.receivedAt) ? 'INCOMPLETE' : 'COMPLETE',
        vaccinations: vaccinations.map(item => ({ name: item.name, receivedAt: item.receivedAt?.toISOString().slice(0, 10) ?? null, state: item.state })),
        notice: 'Missing information is not treated as a clinical conclusion.',
      }, cid);
    }

    if (key === 'patients/me/nutrition' && method === 'GET') {
      const plan = await prisma.nutritionPlan.findFirst({ where: { patientId: patient.id } });
      return ok({
        plan: plan ? parseJson(plan.payload, {}) : { state: 'UNKNOWN', summary: 'No nutrition plan is available.' },
        disclaimer: 'No diet changes are prescribed by MEDMESH.',
      }, cid);
    }

    if (key === 'patients/me/consents' && method === 'GET') {
      const [consents, preference, history] = await Promise.all([
        prisma.patientConsent.findMany({ where: { patientId: patient.id } }),
        prisma.locationPreference.findUnique({ where: { patientId: patient.id } }),
        prisma.locationConsentEvent.findMany({ where: { patientId: patient.id }, orderBy: { createdAt: 'desc' } }),
      ]);
      return ok({
        clinical: consents.some(item => item.scope === 'CLINICAL_RECORD_ACCESS' && item.granted),
        location: preference?.gpsConsent ?? false,
        retainPrecise: preference?.retainPrecise ?? false,
        history: history.map(item => ({ id: item.id, action: item.action, createdAt: item.createdAt.toISOString() })),
      }, cid);
    }

    if (key === 'patients/me/documents' && method === 'GET') {
      const documents = await prisma.medicalDocument.findMany({
        where: { patientId: patient.id },
        include: { record: { include: recordInclude } },
        orderBy: { createdAt: 'desc' },
      });
      return ok({ documents: documents.map(item => ({ ...item, record: item.record ? recordView(item.record) : null })) }, cid);
    }

    if (key === 'patients/me/documents' && method === 'POST') {
      const contentType = request.headers.get('content-type')?.toLowerCase() ?? '';
      let title = '';
      let fileName = '';
      let mimeType: 'application/pdf' | 'image/png' | 'image/jpeg' = 'application/pdf';
      let sizeBytes = 0;
      let departmentName = 'General Medicine';
      let stored: { storageKey: string; provider: string };
      let extraction: any;

      if (contentType.startsWith('multipart/form-data')) {
        let form: FormData;
        try { form = await request.formData(); } catch { return fail('INVALID_MULTIPART', 'The upload could not be read.', 400, undefined, cid); }
        const file = form.get('file');
        const titleValue = form.get('title');
        title = typeof titleValue === 'string' ? titleValue.trim().slice(0, 120) : '';
        if (!(file instanceof File) || !title || file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
          return fail('UNSUPPORTED_FILE', 'Choose a titled PDF, PNG, or JPEG file under 10 MB.', 422, undefined, cid);
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        const detectedMime = mimeForBytes(bytes);
        if (!detectedMime || file.type !== detectedMime) {
          return fail('UNSUPPORTED_FILE', 'The file content must match its declared PDF, PNG, or JPEG type.', 422, undefined, cid);
        }
        fileName = file.name;
        mimeType = detectedMime;
        sizeBytes = file.size;
        departmentName = typeof form.get('department') === 'string' ? String(form.get('department')) : 'General Medicine';
        stored = await localStorageProvider.store({ bytes, fileName, mimeType });
        extraction = await demoDocumentAnalysis.extract({ fileName, mimeType });
      } else if (contentType.includes('json')) {
        const body = await json(request);
        const parsed = validation(documentMetadataSchema, body);
        if (parsed.error) return fail('VALIDATION_ERROR', 'Invalid document metadata.', 422, parsed.error, cid);
        title = parsed.data.title;
        fileName = parsed.data.fileName;
        mimeType = parsed.data.mimeType as 'application/pdf' | 'image/png' | 'image/jpeg';
        sizeBytes = parsed.data.sizeBytes;
        departmentName = parsed.data.department ?? 'General Medicine';
        stored = { storageKey: `${crypto.randomUUID()}.${mimeType.split('/')[1] || 'pdf'}`, provider: 'LocalDevelopmentStorage' };
        extraction = await demoDocumentAnalysis.extract({ fileName, mimeType });
      } else {
        return fail('MULTIPART_REQUIRED', 'Upload a file using multipart/form-data or application/json.', 415, undefined, cid);
      }

      const recordId = crypto.randomUUID();
      const documentId = crypto.randomUUID();
      const general = await departmentByName(departmentName) ?? await departmentByName('General Medicine');
      const created = await prisma.$transaction(async transaction => {
        const record = await transaction.medicalRecord.create({
          data: {
            id: recordId, patientId: patient.id, authorId: user.id, departmentId: general?.id,
            state: VerificationState.AI_EXTRACTED_AWAITING_VERIFICATION, type: 'DOCUMENT', title,
            occurredAt: new Date(), summary: 'Demo extraction produced no clinical values. Clinician verification is required.',
            source: `Original file: ${fileName}`, payload: JSON.stringify({ extractionProvider: extraction.provider, demoExtraction: true }),
          },
          include: recordInclude,
        });
        await transaction.medicalDocument.create({
          data: {
            id: documentId, patientId: patient.id, recordId, storageKey: stored.storageKey,
            originalFileName: fileName, mimeType, sizeBytes,
            storageProvider: stored.provider, extraction: JSON.stringify({ ...extraction, demo: true }),
          },
        });
        await transaction.recordProvenance.create({
          data: { id: crypto.randomUUID(), recordId, authorId: user.id, source: `Original file: ${fileName}`, metadata: JSON.stringify({ storageProvider: stored.provider, immutableOriginalPreserved: true }) },
        });
        return record;
      });
      await audit('DOCUMENT_UPLOADED', user.id, cid, { patientId: patient.id, documentId, recordId });
      return ok({
        document: recordView(created),
        extraction: { provider: extraction.provider, fields: extraction.fields, demo: true, note: 'Demo extraction only: OCR is unavailable and no clinical values were invented.' },
      }, cid);
    }

    if (path[2] === 'documents' && path[3] && method === 'GET') {
      const document = await prisma.medicalDocument.findFirst({ where: { id: path[3], patientId: patient.id } });
      return document ? ok({ document }, cid) : fail('NOT_FOUND', 'Document not found.', 404, undefined, cid);
    }

    if (path[2] === 'records' && path[3] && path[4] === 'provenance' && method === 'GET') {
      const record = await prisma.medicalRecord.findFirst({
        where: { id: path[3], patientId: patient.id },
        include: { ...recordInclude, provenance: true },
      });
      if (!record) return fail('NOT_FOUND', 'Record not found.', 404, undefined, cid);
      return ok({
        recordId: record.id,
        source: record.provenance?.source ?? record.source,
        author: record.author?.name ?? 'Unknown author',
        hospital: record.hospital?.name ?? 'Patient supplied',
        verificationState: record.state,
        revisionCount: record._count.revisions,
        immutableOriginalPreserved: parseJson<{ immutableOriginalPreserved?: boolean }>(record.provenance?.metadata ?? '{}', {}).immutableOriginalPreserved === true,
      }, cid);
    }

    if (key === 'patients/me/correction-requests' && method === 'POST') {
      const parsed = validation(correctionRequestSchema, await json(request));
      if (parsed.error) return fail('VALIDATION_ERROR', 'Invalid correction request.', 422, parsed.error, cid);
      const record = await prisma.medicalRecord.findFirst({ where: { id: parsed.data.recordId, patientId: patient.id } });
      if (!record) return fail('NOT_FOUND', 'Record not found.', 404, undefined, cid);
      const correction = await prisma.correctionRequest.create({
        data: { id: crypto.randomUUID(), patientId: patient.id, recordId: record.id, status: 'REQUESTED', detail: parsed.data.detail },
      });
      await audit('CORRECTION_REQUESTED', user.id, cid, { patientId: patient.id, recordId: record.id });
      return ok(correction, cid);
    }
  }

  if (key.startsWith('location/')) {
    const user = await allow(request, ['PATIENT']);
    if (!user?.patientId) return fail('FORBIDDEN', 'Patient authentication is required.', 403, undefined, cid);
    const patient = await prisma.patient.findUnique({ where: { id: user.patientId } });
    if (!patient) return fail('PATIENT_PROFILE_REQUIRED', 'Complete patient onboarding first.', 409, undefined, cid);
    let preference = await prisma.locationPreference.findUnique({ where: { patientId: patient.id } });
    if (!preference) {
      preference = await prisma.locationPreference.create({ data: { id: crypto.randomUUID(), patientId: patient.id, mode: 'MANUAL_CITY_REQUIRED' } });
    }

    if (key === 'location/detect' && method === 'GET') {
      if (preference.mode === 'MANUAL_CITY') {
        return ok({ city: preference.city, mode: preference.mode, provider: 'Manual city', storedRawIp: false, privacy: 'City-level location only.' }, cid);
      }
      const detected = await demoGeo.locate({ ip: resolveClientIp(request) });
      return ok({
        ...detected,
        city: preference.city || detected.city,
        mode: preference.city ? preference.mode : detected.mode,
        developmentFallback: detected.mode === 'DEVELOPMENT_FALLBACK',
        storedRawIp: false,
        privacy: 'No raw request IP is stored. Kochi is a labelled development fallback, not a detected real location.',
      }, cid);
    }

    if (key === 'location/manual-city' && method === 'POST') {
      const parsed = validation(manualCitySchema, await json(request));
      if (parsed.error) return fail('VALIDATION_ERROR', 'Choose a valid city.', 422, parsed.error, cid);
      preference = await prisma.locationPreference.update({
        where: { patientId: patient.id },
        data: { city: parsed.data.city, mode: 'MANUAL_CITY', latitude: null, longitude: null },
      });
      await audit('LOCATION_MANUAL_CITY', user.id, cid, { patientId: patient.id });
      return ok({ city: preference.city, mode: preference.mode }, cid);
    }

    if (key === 'location/consent' && method === 'POST') {
      const parsed = validation(locationConsentSchema, await json(request));
      if (parsed.error) return fail('VALIDATION_ERROR', 'Invalid location consent.', 422, parsed.error, cid);
      await prisma.$transaction([
        prisma.locationPreference.update({ where: { patientId: patient.id }, data: { gpsConsent: true, retainPrecise: parsed.data.retainPreciseLocation } }),
        prisma.locationConsentEvent.create({ data: { id: crypto.randomUUID(), patientId: patient.id, action: 'GRANTED' } }),
      ]);
      await audit('LOCATION_CONSENT_GRANTED', user.id, cid, { patientId: patient.id, retainPrecise: parsed.data.retainPreciseLocation });
      return ok({ granted: true, retainPreciseLocation: parsed.data.retainPreciseLocation }, cid);
    }

    if (key === 'location/consent' && method === 'DELETE') {
      await prisma.$transaction([
        prisma.locationPreference.update({ where: { patientId: patient.id }, data: { gpsConsent: false, retainPrecise: false, latitude: null, longitude: null } }),
        prisma.locationSearchGrant.deleteMany({ where: { patientId: patient.id } }),
        prisma.locationConsentEvent.create({ data: { id: crypto.randomUUID(), patientId: patient.id, action: 'REVOKED' } }),
      ]);
      await audit('LOCATION_CONSENT_REVOKED', user.id, cid, { patientId: patient.id });
      return ok({ revoked: true }, cid);
    }

    if (key === 'location/precise' && method === 'POST') {
      if (!preference.gpsConsent) return fail('LOCATION_CONSENT_REQUIRED', 'Explicit GPS consent is required before coordinates can be used.', 403, undefined, cid);
      const parsed = validation(preciseLocationSchema, await json(request));
      if (parsed.error) return fail('VALIDATION_ERROR', 'Invalid coordinates.', 422, parsed.error, cid);
      if (preference.retainPrecise) {
        await prisma.locationPreference.update({ where: { patientId: patient.id }, data: parsed.data });
      } else {
        await prisma.locationSearchGrant.deleteMany({ where: { patientId: patient.id } });
        await prisma.locationSearchGrant.create({
          data: { id: crypto.randomUUID(), patientId: patient.id, ...parsed.data, expiresAt: new Date(Date.now() + 5 * 60_000) },
        });
      }
      await audit('PRECISE_LOCATION_USED', user.id, cid, { patientId: patient.id, retained: preference.retainPrecise });
      return ok({ used: true, retained: preference.retainPrecise }, cid);
    }

    const categoryMap: Record<string, string> = {
      'location/hospitals': 'hospital',
      'location/pharmacies': 'pharmacy',
      'location/blood-banks': 'blood-bank',
      'location/ambulances': 'ambulance',
    };
    if ((key === 'location/healthcare' || categoryMap[key]) && method === 'GET') {
      const query = new URL(request.url).searchParams;
      const city = query.get('city') ?? preference.city ?? patient.city;
      if (!city) return fail('MANUAL_CITY_REQUIRED', 'Choose a city before searching for care.', 422, undefined, cid);
      const facilities = await facilityRows({
        city,
        category: categoryMap[key] ?? query.get('category') ?? undefined,
        department: query.get('department') ?? undefined,
      });
      const grant = !preference.retainPrecise
        ? await prisma.locationSearchGrant.findFirst({ where: { patientId: patient.id, expiresAt: { gt: new Date() } }, orderBy: { createdAt: 'desc' } })
        : null;
      const coords = preference.gpsConsent
        ? (preference.retainPrecise && preference.latitude != null && preference.longitude != null
          ? { latitude: preference.latitude, longitude: preference.longitude }
          : grant ? { latitude: grant.latitude, longitude: grant.longitude } : undefined)
        : undefined;
      const results = coords
        ? facilities.map(item => ({ ...item, distanceKm: Number(haversineKm(coords.latitude, coords.longitude, item.latitude, item.longitude).toFixed(1)) })).sort((a, b) => a.distanceKm - b.distanceKm)
        : facilities.map(({ latitude: _latitude, longitude: _longitude, ...item }) => item);
      if (grant) await prisma.locationSearchGrant.delete({ where: { id: grant.id } });
      return ok({
        mode: coords ? 'GPS_PRECISE' : preference.mode,
        facilities: results,
        notice: coords ? 'Distance uses coordinates supplied by your browser after consent.' : 'Approximate city results; exact distances are not shown.',
      }, cid);
    }

    if (path[1] === 'facilities' && path[2] && method === 'GET') {
      const facility = await prisma.healthcareFacility.findUnique({
        where: { id: path[2] },
        include: { facilityDepartments: { include: { department: true } } },
      });
      if (!facility) return fail('NOT_FOUND', 'Facility not found.', 404, undefined, cid);
      const { latitude: _latitude, longitude: _longitude, ...safe } = facility;
      return ok({
        ...safe,
        departments: facility.facilityDepartments.map(item => item.department.name),
        bloodBankNotice: facility.category === 'blood-bank' ? 'Contact the blood bank to confirm current availability.' : undefined,
      }, cid);
    }
  }

  if (key === 'health-review' && method === 'POST') {
    const user = await allow(request, ['PATIENT']);
    if (!user?.patientId) return fail('FORBIDDEN', 'Patient authentication is required.', 403, undefined, cid);
    const review = await new HealthReviewOrchestrator().run(user.patientId);
    await prisma.healthReview.create({
      data: {
        id: review.id, patientId: user.patientId, correlationId: review.correlationId, output: JSON.stringify(review),
        activity: { create: review.activity.map(action => ({ id: crypto.randomUUID(), action })) },
      },
    });
    await audit('HEALTH_REVIEW_RUN', user.id, cid, { patientId: user.patientId, reviewId: review.id });
    return ok(review, cid);
  }

  if (path[0] === 'health-review' && path[1] && method === 'GET') {
    const user = await allow(request, ['PATIENT']);
    if (!user?.patientId) return fail('FORBIDDEN', 'Patient authentication is required.', 403, undefined, cid);
    const review = await prisma.healthReview.findFirst({ where: { id: path[1], patientId: user.patientId }, include: { activity: true } });
    if (!review) return fail('NOT_FOUND', 'Health review not found.', 404, undefined, cid);
    const output = parseJson<Record<string, unknown>>(review.output, {});
    return ok(path[2] === 'activity'
      ? { id: review.id, activity: review.activity.map(item => item.action), correlationId: review.correlationId }
      : output, cid);
  }

  if (key === 'report-analysis' && method === 'POST') {
    const user = await current(request);
    if (!user) return fail('UNAUTHENTICATED', 'Sign in is required.', 401, undefined, cid);
    const parsed = validation(reportAnalysisSchema, await json(request));
    if (parsed.error) return fail('VALIDATION_ERROR', 'Select a valid report.', 422, parsed.error, cid);
    const record = await prisma.medicalRecord.findUnique({ where: { id: parsed.data.recordId } });
    if (!record) return fail('NOT_FOUND', 'Record not found.', 404, undefined, cid);
    const owned = user.patientId === record.patientId;
    if (!owned && !await staffCanAccessPatient(user, record.patientId)) return fail('FORBIDDEN', 'You cannot access this report.', 403, undefined, cid);
    return ok({ explanation: await reportExplanation(record), source: { id: record.id, date: record.occurredAt.toISOString() }, disclaimer: 'Demo explanation; not a clinical record or diagnosis.' }, cid);
  }

  if (key === 'medication-check' && method === 'POST') {
    const user = await allow(request, ['PATIENT']);
    if (!user?.patientId) return fail('FORBIDDEN', 'Patient authentication is required.', 403, undefined, cid);
    return ok({ warnings: await new MedicationSafetyService().check(user.patientId) }, cid);
  }

  if (key === 'specialist-recommendation' && method === 'POST') {
    const user = await allow(request, ['PATIENT']);
    if (!user) return fail('FORBIDDEN', 'Patient authentication is required.', 403, undefined, cid);
    return ok(await new SpecialistRecommendationService().recommend(), cid);
  }

  if (key === 'reminders/propose' && method === 'POST') {
    const user = await allow(request, ['PATIENT']);
    if (!user?.patientId) return fail('FORBIDDEN', 'Patient authentication is required.', 403, undefined, cid);
    const parsed = validation(reminderSchema, await json(request));
    if (parsed.error) return fail('VALIDATION_ERROR', 'Invalid reminder.', 422, parsed.error, cid);
    const reminder = await prisma.reminder.create({
      data: {
        id: crypto.randomUUID(), patientId: user.patientId, title: parsed.data.title,
        at: new Date(parsed.data.at ?? Date.now() + 86_400_000), repeat: parsed.data.repeat, confirmed: false,
      },
    });
    return ok({ reminder: { ...reminder, at: reminder.at.toISOString() }, confirmationRequired: true }, cid);
  }

  if (path[0] === 'reminders' && path[1] && path[2] === 'confirm' && method === 'POST') {
    const user = await allow(request, ['PATIENT']);
    if (!user?.patientId) return fail('FORBIDDEN', 'Patient authentication is required.', 403, undefined, cid);
    const reminder = await prisma.reminder.findFirst({ where: { id: path[1], patientId: user.patientId } });
    if (!reminder) return fail('NOT_FOUND', 'Reminder not found.', 404, undefined, cid);
    const updated = await prisma.reminder.update({ where: { id: reminder.id }, data: { confirmed: true } });
    const calendar = await demoCalendar.exportIcs({ title: updated.title, at: updated.at.toISOString() });
    await audit('REMINDER_CONFIRMED', user.id, cid, { patientId: user.patientId, reminderId: reminder.id });
    return ok({ reminder: { ...updated, at: updated.at.toISOString() }, ics: calendar.content }, cid);
  }

  if (key === 'appointments/request' && method === 'POST') {
    const user = await allow(request, ['PATIENT']);
    if (!user?.patientId) return fail('FORBIDDEN', 'Patient authentication is required.', 403, undefined, cid);
    const parsed = validation(appointmentSchema, await json(request));
    if (parsed.error) return fail('VALIDATION_ERROR', 'Invalid appointment request.', 422, parsed.error, cid);
    const [hospital, department] = await Promise.all([
      prisma.hospital.findUnique({ where: { id: parsed.data.hospitalId } }),
      departmentByName(parsed.data.department),
    ]);
    if (!hospital) return fail('NOT_FOUND', 'Hospital not found.', 404, undefined, cid);
    const appointment = await prisma.appointment.create({
      data: {
        id: crypto.randomUUID(), patientId: user.patientId, hospitalId: hospital.id, departmentId: department?.id,
        scheduledAt: new Date(parsed.data.preferredAt ?? Date.now() + 7 * 86_400_000), status: 'REQUESTED', note: parsed.data.note,
      },
      include: { hospital: true, department: true },
    });
    await audit('APPOINTMENT_REQUESTED', user.id, cid, { patientId: user.patientId, hospitalId: hospital.id });
    return ok({ appointment: appointmentView(appointment), notice: 'Requested only. It is not confirmed until a hospital changes the status.' }, cid);
  }

  if (path[0] === 'appointments' && path[1] && path[2] === 'status' && method === 'PATCH') {
    const user = await allow(request, ['DOCTOR', 'HOSPITAL_ADMINISTRATOR']);
    if (!user) return fail('FORBIDDEN', 'Staff authorization is required.', 403, undefined, cid);
    const parsed = validation(appointmentStatusSchema, await json(request));
    if (parsed.error) return fail('VALIDATION_ERROR', 'Invalid appointment status.', 422, parsed.error, cid);
    const appointment = await prisma.appointment.findUnique({ where: { id: path[1] } });
    const membership = appointment
      ? await prisma.staffMembership.findFirst({ where: { userId: user.id, hospitalId: appointment.hospitalId, active: true } })
      : null;
    if (!appointment || !membership) return fail('NOT_FOUND', 'Appointment not found for your hospital.', 404, undefined, cid);
    const updated = await prisma.appointment.update({ where: { id: appointment.id }, data: { status: parsed.data.status }, include: { hospital: true, department: true } });
    await audit('APPOINTMENT_STATUS_CHANGED', user.id, cid, { patientId: appointment.patientId, hospitalId: appointment.hospitalId });
    return ok(appointmentView(updated), cid);
  }

  if (key === 'medicine-orders/request' && method === 'POST') {
    const user = await allow(request, ['PATIENT']);
    if (!user?.patientId) return fail('FORBIDDEN', 'Patient authentication is required.', 403, undefined, cid);
    const parsed = validation(medicineOrderSchema, await json(request));
    if (parsed.error) return fail('VALIDATION_ERROR', 'Invalid medicine order request.', 422, parsed.error, cid);
    const medication = await prisma.medication.findFirst({ where: { id: parsed.data.medicationId, patientId: user.patientId, active: true } });
    if (!medication) return fail('NOT_FOUND', 'Active prescription medicine not found.', 404, undefined, cid);
    const order = await prisma.medicineOrderRequest.create({
      data: { id: crypto.randomUUID(), patientId: user.patientId, medicationId: medication.id, quantity: parsed.data.quantity, preference: parsed.data.preference, status: 'DEMO_REQUESTED' },
    });
    await audit('DEMO_MEDICINE_ORDER_REQUESTED', user.id, cid, { patientId: user.patientId, orderId: order.id });
    return ok({ ...order, medication: medication.name, notice: 'Demo only: no pharmacy fulfilment occurred.' }, cid);
  }

  if (path[0] === 'staff') {
    const user = await allow(request, ['DOCTOR', 'HOSPITAL_ADMINISTRATOR']);
    if (!user) return fail('FORBIDDEN', 'Authorized staff authentication is required.', 403, undefined, cid);

    if (path[1] === 'patients' && path[2] && path.length === 3 && method === 'GET') {
      const patient = await prisma.patient.findUnique({
        where: { registrationNumber: decodeURIComponent(path[2]) },
        include: {
          records: { include: recordInclude, orderBy: { occurredAt: 'desc' } },
          medications: { where: { active: true } },
          appointments: { include: { hospital: true, department: true } },
        },
      });
      if (!patient || !await staffCanAccessPatient(user, patient.id)) return fail('FORBIDDEN', 'Patient consent or hospital membership does not permit this access.', 403, undefined, cid);
      await audit('STAFF_PATIENT_READ', user.id, cid, { patientId: patient.id });
      return ok({
        patient: {
          ...patientProfile(patient),
          records: patient.records.map(recordView),
          medications: patient.medications,
          appointments: patient.appointments.map(appointmentView),
        },
        permitted: true,
      }, cid);
    }

    if (path[1] === 'patients' && path[2] && path[3] === 'records' && method === 'POST') {
      if (user.role !== 'DOCTOR') return fail('CLINICAL_ROLE_REQUIRED', 'Only a doctor may create clinical records.', 403, undefined, cid);
      if (!await staffCanAccessPatient(user, path[2])) return fail('FORBIDDEN', 'Patient consent or hospital membership does not permit this access.', 403, undefined, cid);
      const parsed = validation(recordSchema, await json(request));
      if (parsed.error) return fail('VALIDATION_ERROR', 'Invalid clinical record.', 422, parsed.error, cid);
      const membership = (await membershipsFor(user.id))[0];
      const department = await departmentByName(parsed.data.department);
      if (!membership) return fail('FORBIDDEN', 'Active hospital membership is required.', 403, undefined, cid);
      const created = await prisma.$transaction(async transaction => {
        const record = await transaction.medicalRecord.create({
          data: {
            id: crypto.randomUUID(), patientId: path[2], authorId: user.id, hospitalId: membership.hospitalId,
            departmentId: department?.id, state: VerificationState.DOCTOR_VERIFIED, type: parsed.data.type,
            title: parsed.data.title, summary: parsed.data.summary,
            occurredAt: new Date(parsed.data.occurredAt ?? Date.now()), source: 'Staff-created clinical record',
          },
          include: recordInclude,
        });
        await transaction.recordRevision.create({ data: { id: crypto.randomUUID(), recordId: record.id, actorId: user.id, payload: JSON.stringify(recordView(record)) } });
        await transaction.recordProvenance.create({ data: { id: crypto.randomUUID(), recordId: record.id, authorId: user.id, source: record.source, metadata: JSON.stringify({ hospitalId: membership.hospitalId }) } });
        return record;
      });
      await audit('CLINICAL_RECORD_CREATED', user.id, cid, { patientId: path[2], hospitalId: membership.hospitalId });
      return ok(recordView(created), cid);
    }

    if (path[1] === 'patients' && path[2] && path[3] === 'prescriptions' && method === 'POST') {
      if (user.role !== 'DOCTOR') return fail('CLINICAL_ROLE_REQUIRED', 'Only a doctor may prescribe.', 403, undefined, cid);
      if (!await staffCanAccessPatient(user, path[2])) return fail('FORBIDDEN', 'Patient consent or hospital membership does not permit this access.', 403, undefined, cid);
      const parsed = validation(prescriptionSchema, await json(request));
      if (parsed.error) return fail('VALIDATION_ERROR', 'Invalid prescription.', 422, parsed.error, cid);
      const medication = await prisma.$transaction(async transaction => {
        const med = await transaction.medication.create({
          data: {
            id: crypto.randomUUID(), patientId: path[2], ...parsed.data,
            source: `Prescription by ${user.name}`, nextDose: '08:00',
          },
        });
        const prescription = await transaction.prescription.create({
          data: { id: crypto.randomUUID(), patientId: path[2], authorId: user.id, issuedAt: new Date() },
        });
        await transaction.prescriptionItem.create({
          data: { id: crypto.randomUUID(), prescriptionId: prescription.id, medicationId: med.id, dose: med.dose, frequency: med.frequency },
        });
        return med;
      });
      await audit('PRESCRIPTION_CREATED', user.id, cid, { patientId: path[2] });
      return ok({ ...medication, next: medication.nextDose }, cid);
    }

    if (path[1] === 'patients' && path[2] && path[3] === 'followups' && method === 'POST') {
      if (user.role !== 'DOCTOR') return fail('CLINICAL_ROLE_REQUIRED', 'Only a doctor may set a clinical follow-up.', 403, undefined, cid);
      if (!await staffCanAccessPatient(user, path[2])) return fail('FORBIDDEN', 'Patient consent or hospital membership does not permit this access.', 403, undefined, cid);
      const body = await json(request) as Record<string, unknown>;
      const dueAt = typeof body.dueAt === 'string' && !Number.isNaN(Date.parse(body.dueAt)) ? new Date(body.dueAt) : new Date(Date.now() + 30 * 86_400_000);
      const department = typeof body.department === 'string' ? body.department.slice(0, 80) : 'General Medicine';
      const followUp = await prisma.followUp.create({
        data: { id: crypto.randomUUID(), patientId: path[2], department, dueAt, status: 'PENDING', createdById: user.id },
      });
      await audit('FOLLOWUP_SET', user.id, cid, { patientId: path[2] });
      return ok({ followup: { ...followUp, dueAt: dueAt.toISOString() }, reminderProposal: { title: `Arrange ${department} follow-up`, at: dueAt.toISOString(), requiresConfirmation: true } }, cid);
    }

    if (path[1] === 'records' && path[2] && path[3] === 'verify' && method === 'POST') {
      if (user.role !== 'DOCTOR') return fail('CLINICAL_ROLE_REQUIRED', 'Only a doctor may verify an extracted record.', 403, undefined, cid);
      const record = await prisma.medicalRecord.findUnique({ where: { id: path[2] }, include: recordInclude });
      if (!record || !await staffCanAccessPatient(user, record.patientId)) return fail('NOT_FOUND', 'Record not found for an authorized patient.', 404, undefined, cid);
      if (record.hospitalId) {
        const membership = await prisma.staffMembership.findFirst({ where: { userId: user.id, hospitalId: record.hospitalId, active: true } });
        if (!membership) return fail('FORBIDDEN', 'Your hospital membership does not permit this verification.', 403, undefined, cid);
      }
      const updated = await prisma.$transaction(async transaction => {
        const item = await transaction.medicalRecord.update({ where: { id: record.id }, data: { state: VerificationState.DOCTOR_VERIFIED }, include: recordInclude });
        await transaction.recordRevision.create({ data: { id: crypto.randomUUID(), recordId: record.id, actorId: user.id, payload: JSON.stringify(recordView(item)) } });
        return item;
      });
      await audit('RECORD_VERIFIED', user.id, cid, { patientId: record.patientId, hospitalId: record.hospitalId });
      return ok(recordView(updated), cid);
    }

    if (path[1] === 'records' && path[2] && path[3] === 'classify' && method === 'POST') {
      const record = await prisma.medicalRecord.findUnique({ where: { id: path[2] } });
      if (!record || !await staffCanAccessPatient(user, record.patientId)) return fail('NOT_FOUND', 'Record not found for an authorized patient.', 404, undefined, cid);
      const body = await json(request) as Record<string, unknown>;
      const departmentName = typeof body.department === 'string' ? body.department : 'General Medicine';
      const department = await departmentByName(departmentName);
      const membership = (await membershipsFor(user.id))[0];
      if (!membership) return fail('FORBIDDEN', 'Active hospital membership is required.', 403, undefined, cid);
      const updated = await prisma.medicalRecord.update({
        where: { id: record.id },
        data: { departmentId: department?.id, hospitalId: membership.hospitalId, state: VerificationState.HOSPITAL_UPLOADED },
        include: recordInclude,
      });
      await prisma.recordRevision.create({ data: { id: crypto.randomUUID(), recordId: record.id, actorId: user.id, payload: JSON.stringify(recordView(updated)) } });
      await audit('DOCUMENT_CLASSIFIED', user.id, cid, { patientId: record.patientId, hospitalId: membership.hospitalId });
      return ok(recordView(updated), cid);
    }
  }

  if (key.startsWith('admin/')) {
    const user = await allow(request, ['HOSPITAL_ADMINISTRATOR', 'SYSTEM_ADMINISTRATOR']);
    if (!user) return fail('FORBIDDEN', 'Administrator authentication is required.', 403, undefined, cid);
    const system = user.role === 'SYSTEM_ADMINISTRATOR';
    const memberships = system ? [] : await membershipsFor(user.id);
    const hospitalIds = memberships.map(item => item.hospitalId);

    if (key === 'admin/audit' && method === 'GET') {
      const events = await prisma.auditEvent.findMany({
        where: system ? {} : { actor: { memberships: { some: { hospitalId: { in: hospitalIds }, active: true } } } },
        orderBy: { createdAt: 'desc' },
        take: 50,
      });
      return ok({ events: events.map(item => ({ id: item.id, at: item.createdAt.toISOString(), action: item.action, actor: item.actorId, correlationId: item.correlationId })) }, cid);
    }

    if (key === 'admin/provider-health' && method === 'GET') {
      if (!system) return fail('FORBIDDEN', 'Only a system administrator may inspect all providers.', 403, undefined, cid);
      const providers = await prisma.providerHealthEvent.findMany({ orderBy: { provider: 'asc' } });
      return ok({ providers: providers.map(item => ({ name: item.provider, status: item.status, live: item.live, checkedAt: item.createdAt.toISOString() })) }, cid);
    }

    if (key === 'admin/hospitals' && method === 'GET') {
      const hospitals = await prisma.hospital.findMany({ where: system ? {} : { id: { in: hospitalIds } }, orderBy: { name: 'asc' } });
      return ok({ hospitals, synthetic: true }, cid);
    }
    if (key === 'admin/hospitals' && method === 'POST') {
      if (!system) return fail('FORBIDDEN', 'Only a system administrator may register hospitals.', 403, undefined, cid);
      const parsed = validation(hospitalSchema, await json(request));
      if (parsed.error) return fail('VALIDATION_ERROR', 'Invalid hospital.', 422, parsed.error, cid);
      const hospital = await prisma.hospital.create({ data: { id: crypto.randomUUID(), ...parsed.data, metadata: JSON.stringify({ status: 'DRAFT' }) } });
      await audit('HOSPITAL_CREATED', user.id, cid, { hospitalId: hospital.id });
      return ok({ ...hospital, status: 'DRAFT', created: true }, cid);
    }

    if (key === 'admin/departments' && method === 'GET') {
      const departments = await prisma.department.findMany({ orderBy: { name: 'asc' } });
      return ok({ departments: departments.map(item => item.name) }, cid);
    }
    if (key === 'admin/departments' && method === 'POST') {
      if (!system) return fail('FORBIDDEN', 'Only a system administrator may create departments.', 403, undefined, cid);
      const parsed = validation(departmentSchema, await json(request));
      if (parsed.error) return fail('VALIDATION_ERROR', 'Invalid department.', 422, parsed.error, cid);
      const department = await prisma.department.create({ data: { id: crypto.randomUUID(), name: parsed.data.name } });
      await audit('DEPARTMENT_CREATED', user.id, cid);
      return ok({ department, created: true }, cid);
    }

    if (key === 'admin/staff-memberships' && method === 'GET') {
      const staff = await prisma.staffMembership.findMany({
        where: system ? {} : { hospitalId: { in: hospitalIds } },
        include: { user: true, hospital: true, department: true },
      });
      return ok({ memberships: staff.map(item => ({ id: item.id, userId: item.userId, name: item.user.name, role: item.user.role, hospitalId: item.hospitalId, hospital: item.hospital.name, department: item.department?.name ?? null, active: item.active })) }, cid);
    }
    if (key === 'admin/staff-memberships' && method === 'POST') {
      const parsed = validation(staffMembershipSchema, await json(request));
      if (parsed.error) return fail('VALIDATION_ERROR', 'Invalid staff membership.', 422, parsed.error, cid);
      if (!system && !hospitalIds.includes(parsed.data.hospitalId)) return fail('FORBIDDEN', 'You may manage staff only for your hospital.', 403, undefined, cid);
      const target = await prisma.user.findUnique({ where: { id: parsed.data.userId } });
      const hospital = await prisma.hospital.findUnique({ where: { id: parsed.data.hospitalId } });
      if (!target || target.role === PrismaRole.PATIENT || !hospital) return fail('VALIDATION_ERROR', 'Choose a staff account and valid hospital.', 422, undefined, cid);
      const department = parsed.data.department ? await departmentByName(parsed.data.department) : null;
      const membership = await prisma.staffMembership.create({
        data: { id: crypto.randomUUID(), userId: target.id, hospitalId: hospital.id, departmentId: department?.id, active: true },
      });
      await audit('STAFF_MEMBERSHIP_CREATED', user.id, cid, { hospitalId: hospital.id });
      return ok({ ...membership, created: true }, cid);
    }

    if (key === 'admin/appointments' && method === 'GET') {
      const appointments = await prisma.appointment.findMany({
        where: system ? {} : { hospitalId: { in: hospitalIds } },
        include: { patient: true, hospital: true, department: true },
        orderBy: { scheduledAt: 'asc' },
      });
      return ok({ appointments: appointments.map(item => ({ ...appointmentView(item), patientId: item.patientId, patient: item.patient.fullName })) }, cid);
    }

    if (key === 'admin/accounts' && method === 'GET') {
      if (!system) return fail('FORBIDDEN', 'Only a system administrator may manage accounts.', 403, undefined, cid);
      const accounts = await prisma.user.findMany({ orderBy: { name: 'asc' } });
      return ok({ accounts: accounts.map(item => ({ id: item.id, name: item.name, email: item.email, role: item.role, status: item.status })) }, cid);
    }
    if (path[1] === 'accounts' && path[2] && method === 'PATCH') {
      if (!system) return fail('FORBIDDEN', 'Only a system administrator may manage accounts.', 403, undefined, cid);
      const parsed = validation(accountStatusSchema, await json(request));
      if (parsed.error) return fail('VALIDATION_ERROR', 'Invalid account status.', 422, parsed.error, cid);
      const account = await prisma.user.update({ where: { id: path[2] }, data: { status: parsed.data.status } });
      if (parsed.data.status === 'DISABLED') await prisma.session.updateMany({ where: { userId: account.id, revokedAt: null }, data: { revokedAt: new Date() } });
      await audit('ACCOUNT_STATUS_CHANGED', user.id, cid, { accountId: account.id, status: account.status });
      return ok({ id: account.id, status: account.status }, cid);
    }
  }

  return fail('NOT_FOUND', `No endpoint matches ${method} /api/${key}`, 404, undefined, cid);
}
