import { AccountStatus, PrismaClient, Role, VerificationState } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

const departments = ['General Medicine', 'Cardiology', 'Nephrology', 'Endocrinology', 'Neurology', 'Pulmonology', 'Gastroenterology'];
const departmentId = (name: string) => `d-${name.toLowerCase().replaceAll(' ', '-')}`;

const users = [
  { id: 'u-patient', email: 'patient@medmesh.demo', password: 'Patient@123', name: 'Anjali Menon', role: Role.PATIENT },
  { id: 'u-doctor', email: 'doctor@medmesh.demo', password: 'Doctor@123', name: 'Dr. Nikhil Varma', role: Role.DOCTOR },
  { id: 'u-admin', email: 'admin@medmesh.demo', password: 'Admin@123', name: 'Maya Joseph', role: Role.HOSPITAL_ADMINISTRATOR },
  { id: 'u-system', email: 'system@medmesh.demo', password: 'System@123', name: 'System Administrator', role: Role.SYSTEM_ADMINISTRATOR },
];

const facilities = [
  { id: 'h-lakeside', name: 'Lakeside Medical Centre', category: 'hospital', city: 'Kochi', latitude: 9.958, longitude: 76.299, departments: ['Nephrology', 'Cardiology', 'Endocrinology'], emergency: true, wheelchair: true, twentyFourHours: true, phone: '+91 484 400 0100', verification: 'VERIFIED', stockStatus: null },
  { id: 'h-ernakulam', name: 'Ernakulam Specialty Hospital', category: 'hospital', city: 'Kochi', latitude: 9.981, longitude: 76.282, departments: ['Nephrology', 'General Medicine'], emergency: true, wheelchair: false, twentyFourHours: true, phone: '+91 484 400 0200', verification: 'VERIFIED', stockStatus: null },
  { id: 'p-harbour', name: 'Harbour Care Pharmacy', category: 'pharmacy', city: 'Kochi', latitude: 9.966, longitude: 76.286, departments: [], emergency: false, wheelchair: false, twentyFourHours: false, phone: '+91 484 400 0300', verification: 'COMMUNITY_LISTED', stockStatus: null },
  { id: 'b-kochi', name: 'Kochi District Blood Centre', category: 'blood-bank', city: 'Kochi', latitude: 9.969, longitude: 76.291, departments: [], emergency: false, wheelchair: false, twentyFourHours: false, phone: '+91 484 400 0400', verification: 'VERIFIED', stockStatus: 'UNKNOWN' },
  { id: 'a-kochi', name: 'Kochi Ambulance Helpline', category: 'ambulance', city: 'Kochi', latitude: 9.970, longitude: 76.289, departments: [], emergency: true, wheelchair: false, twentyFourHours: true, phone: '112', verification: 'VERIFIED', stockStatus: null },
];

const records = [
  { id: 'r1', type: 'LAB_RESULT', title: 'Kidney function panel', department: 'Nephrology', occurredAt: '2026-07-01T08:00:00.000Z', state: VerificationState.DOCTOR_VERIFIED, summary: 'Creatinine 2.1 mg/dL, increased from 1.5 mg/dL six months ago.', authorId: 'u-doctor', source: 'Lakeside laboratory report', payload: { creatinineMgDl: 2.1, priorCreatinineMgDl: 1.5, synthetic: true } },
  { id: 'r2', type: 'CONSULTATION', title: 'Diabetes follow-up', department: 'Endocrinology', occurredAt: '2026-06-13T08:00:00.000Z', state: VerificationState.DOCTOR_VERIFIED, summary: 'HbA1c above the agreed target; medication adherence discussed.', authorId: 'u-doctor', source: 'Clinical consultation', payload: { synthetic: true } },
  { id: 'r3', type: 'PRESCRIPTION', title: 'Cardiology prescription', department: 'Cardiology', occurredAt: '2026-05-22T08:00:00.000Z', state: VerificationState.DOCTOR_VERIFIED, summary: 'Blood pressure treatment renewed.', authorId: 'u-doctor', source: 'Signed prescription', payload: { synthetic: true } },
  { id: 'r4', type: 'DOCUMENT', title: 'Patient-uploaded old scan', department: 'General Medicine', occurredAt: '2026-04-02T08:00:00.000Z', state: VerificationState.AI_EXTRACTED_AWAITING_VERIFICATION, summary: 'Demo document classification pending clinician verification.', authorId: 'u-patient', source: 'Uploaded PDF', payload: { synthetic: true, extractionProvider: 'DemoDocumentExtractor' } },
];

async function main() {
  for (const item of users) {
    const passwordHash = await bcrypt.hash(item.password, 12);
    await prisma.user.upsert({
      where: { email: item.email },
      update: { name: item.name, role: item.role, status: AccountStatus.ACTIVE },
      create: { id: item.id, email: item.email, passwordHash, name: item.name, role: item.role },
    });
  }

  await prisma.hospital.upsert({
    where: { id: 'h-lakeside' },
    update: { name: 'Lakeside Medical Centre', city: 'Kochi' },
    create: { id: 'h-lakeside', name: 'Lakeside Medical Centre', city: 'Kochi', metadata: JSON.stringify({ synthetic: true }) },
  });

  for (const name of departments) {
    await prisma.department.upsert({ where: { name }, update: {}, create: { id: departmentId(name), name } });
  }

  await prisma.patient.upsert({
    where: { userId: 'u-patient' },
    update: {},
    create: {
      id: 'p-anjali',
      userId: 'u-patient',
      registrationNumber: 'MM-KOC-24001',
      fullName: 'Anjali Menon',
      dob: new Date('1975-04-12T00:00:00.000Z'),
      sex: 'Female',
      bloodGroup: 'B+',
      city: 'Kochi',
      address: 'Kadavanthra, Kochi',
      emergencyContact: 'Ravi Menon • +91 90000 00001',
      accessibilityNeeds: 'Large-text preference',
      allergiesJson: JSON.stringify(['Penicillin']),
      conditionsJson: JSON.stringify(['Type 2 diabetes', 'Hypertension', 'Chronic kidney disease']),
      sensitivePinHash: await bcrypt.hash('2468', 12),
    },
  });

  await prisma.doctorProfile.upsert({
    where: { userId: 'u-doctor' },
    update: { specialty: 'Nephrology' },
    create: { id: 'dp-doctor', userId: 'u-doctor', specialty: 'Nephrology' },
  });

  for (const [id, userId] of [['sm-doctor-lakeside', 'u-doctor'], ['sm-admin-lakeside', 'u-admin']] as const) {
    await prisma.staffMembership.upsert({
      where: { id },
      update: { active: true },
      create: { id, userId, hospitalId: 'h-lakeside', active: true },
    });
  }

  await prisma.patientConsent.upsert({
    where: { patientId_scope: { patientId: 'p-anjali', scope: 'CLINICAL_RECORD_ACCESS' } },
    update: { granted: true },
    create: { id: 'consent-clinical-anjali', patientId: 'p-anjali', scope: 'CLINICAL_RECORD_ACCESS', granted: true },
  });
  await prisma.locationPreference.upsert({
    where: { patientId: 'p-anjali' },
    update: {},
    create: { id: 'loc-anjali', patientId: 'p-anjali', city: 'Kochi', mode: 'DEVELOPMENT_FALLBACK', gpsConsent: false },
  });

  for (const facility of facilities) {
    await prisma.healthcareFacility.upsert({
      where: { id: facility.id },
      update: { name: facility.name, category: facility.category, city: facility.city },
      create: {
        id: facility.id, name: facility.name, category: facility.category, city: facility.city,
        latitude: facility.latitude, longitude: facility.longitude, emergency: facility.emergency,
        wheelchair: facility.wheelchair, twentyFourHours: facility.twentyFourHours, phone: facility.phone,
        verification: facility.verification, stockStatus: facility.stockStatus, metadata: JSON.stringify({ synthetic: true }),
      },
    });
    for (const name of facility.departments) {
      await prisma.facilityDepartment.upsert({
        where: { facilityId_departmentId: { facilityId: facility.id, departmentId: departmentId(name) } },
        update: {},
        create: { id: `fd-${facility.id}-${departmentId(name)}`, facilityId: facility.id, departmentId: departmentId(name) },
      });
    }
  }

  for (const record of records) {
    await prisma.medicalRecord.upsert({
      where: { id: record.id },
      update: {},
      create: {
        id: record.id, patientId: 'p-anjali', authorId: record.authorId, hospitalId: record.id === 'r4' ? null : 'h-lakeside',
        departmentId: departmentId(record.department), state: record.state, type: record.type, title: record.title,
        occurredAt: new Date(record.occurredAt), summary: record.summary, source: record.source, payload: JSON.stringify(record.payload),
      },
    });
    await prisma.recordProvenance.upsert({
      where: { recordId: record.id },
      update: {},
      create: { id: `prov-${record.id}`, recordId: record.id, authorId: record.authorId, source: record.source, metadata: JSON.stringify({ immutableOriginalPreserved: true }) },
    });
    if (record.id !== 'r4') {
      await prisma.recordRevision.upsert({
        where: { id: `rev-${record.id}-1` },
        update: {},
        create: { id: `rev-${record.id}-1`, recordId: record.id, actorId: record.authorId, payload: JSON.stringify(record) },
      });
    }
  }

  await prisma.medicalDocument.upsert({
    where: { id: 'doc-r4' },
    update: {},
    create: {
      id: 'doc-r4', patientId: 'p-anjali', recordId: 'r4', storageKey: 'seed/historical-scan.pdf',
      originalFileName: 'historical-scan.pdf', mimeType: 'application/pdf', sizeBytes: 0,
      storageProvider: 'SyntheticSeedStorage', extraction: JSON.stringify({ provider: 'DemoDocumentExtractor', fields: [], demo: true }),
    },
  });

  const medications = [
    { id: 'm1', name: 'Metformin', dose: '500 mg', frequency: 'Twice daily with food', route: 'Oral', source: 'Endocrinology prescription', renalCaution: true, nextDose: '08:00' },
    { id: 'm2', name: 'Lisinopril', dose: '10 mg', frequency: 'Once daily', route: 'Oral', source: 'Cardiology prescription', renalCaution: true, nextDose: '20:00' },
    { id: 'm3', name: 'Atorvastatin', dose: '20 mg', frequency: 'Nightly', route: 'Oral', source: 'Cardiology prescription', renalCaution: false, nextDose: '22:00' },
  ];
  for (const medication of medications) {
    await prisma.medication.upsert({ where: { id: medication.id }, update: {}, create: { ...medication, patientId: 'p-anjali' } });
  }

  for (const appointment of [
    { id: 'a1', department: 'Nephrology', at: '2026-07-25T09:30:00.000Z', status: 'REQUESTED' },
    { id: 'a2', department: 'Endocrinology', at: '2026-05-01T09:00:00.000Z', status: 'COMPLETED' },
  ]) {
    await prisma.appointment.upsert({
      where: { id: appointment.id }, update: {},
      create: { id: appointment.id, patientId: 'p-anjali', hospitalId: 'h-lakeside', departmentId: departmentId(appointment.department), scheduledAt: new Date(appointment.at), status: appointment.status },
    });
  }

  for (const vaccination of [
    { id: 'v1', name: 'Influenza', receivedAt: new Date('2025-10-12T00:00:00.000Z'), state: VerificationState.DOCTOR_VERIFIED },
    { id: 'v2', name: 'Pneumococcal', receivedAt: null, state: VerificationState.PATIENT_UPLOADED_UNVERIFIED },
  ]) await prisma.vaccination.upsert({ where: { id: vaccination.id }, update: {}, create: { ...vaccination, patientId: 'p-anjali' } });

  await prisma.nutritionPlan.upsert({
    where: { id: 'np1' }, update: {},
    create: { id: 'np1', patientId: 'p-anjali', payload: JSON.stringify({ state: 'PATIENT_UPLOADED_UNVERIFIED', summary: 'Balanced meals and clinician-approved dietary planning may be appropriate for discussion.' }) },
  });

  for (const provider of ['DemoIpGeo', 'DemoPlaces', 'DemoDocumentExtractor', 'DemoLlmProvider', 'DemoNotificationProvider']) {
    await prisma.providerHealthEvent.upsert({
      where: { id: `provider-${provider}` }, update: { status: 'HEALTHY', live: false },
      create: { id: `provider-${provider}`, provider, status: 'HEALTHY', live: false },
    });
  }
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (error) => {
    console.error(error);
    await prisma.$disconnect();
    process.exit(1);
  });
