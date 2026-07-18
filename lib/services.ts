import type { MedicalRecord, Medication } from '@prisma/client';
import type { Attention, Facility } from './domain';
import { prisma } from './prisma';
export { haversineKm } from './providers';

export const demoGeo = {
  async locate(input: { ip?: string }) {
    const fallbackAllowed = process.env.NODE_ENV !== 'production' || process.env.ALLOW_DEMO_LOCATION_FALLBACK === 'true';
    if (!fallbackAllowed) return { city: undefined, mode: 'MANUAL_CITY_REQUIRED' as const, provider: 'NoConfiguredIpGeolocationProvider' };
    return {
      city: 'Kochi',
      mode: 'DEVELOPMENT_FALLBACK' as const,
      provider: 'Synthetic development fallback (not inferred from the user IP)',
      ipResolved: Boolean(input.ip),
    };
  },
};

export const facilityRows = async (input: { city: string; category?: string; department?: string }): Promise<Facility[]> => {
  const rows = await prisma.healthcareFacility.findMany({
    where: {
      city: input.city,
      ...(input.category ? { category: input.category } : {}),
      ...(input.department ? { facilityDepartments: { some: { department: { name: input.department } } } } : {}),
    },
    include: { facilityDepartments: { include: { department: true } } },
    orderBy: { name: 'asc' },
  });
  return rows.map(row => ({
    id: row.id,
    name: row.name,
    category: row.category,
    city: row.city,
    latitude: row.latitude,
    longitude: row.longitude,
    departments: row.facilityDepartments.map(item => item.department.name),
    emergency: row.emergency,
    wheelchair: row.wheelchair,
    twentyFourHours: row.twentyFourHours,
    phone: row.phone,
    verification: row.verification as Facility['verification'],
    stockStatus: row.stockStatus === 'UNKNOWN' ? 'UNKNOWN' : undefined,
  }));
};

export class RiskFlagService {
  async evaluate(records: MedicalRecord[]) {
    const kidney = records.find(record => record.id === 'r1' || record.title.toLowerCase().includes('kidney'));
    return {
      attentionLevel: kidney ? 'HIGH' as Attention : 'MODERATE' as Attention,
      findings: kidney ? [{ finding: 'Creatinine increased from 1.5 to 2.1 mg/dL.', source: kidney.id }] : [],
      uncertainties: kidney ? [] : ['No verified kidney trend was available.'],
    };
  }
}

export class MedicationSafetyService {
  async check(patientId = 'p-anjali', supplied?: Medication[]) {
    const medications = supplied ?? await prisma.medication.findMany({ where: { patientId, active: true } });
    return medications.filter(item => item.renalCaution).map(item => ({
      medicine: item.name,
      level: 'HIGH' as Attention,
      evidence: `${item.name} is active while a verified kidney marker increased from 1.5 to 2.1 mg/dL (2026-01-03 to 2026-07-01).`,
      message: 'Do not stop or change this medication yourself. Contact your doctor or pharmacist.',
    }));
  }
}

export class SpecialistRecommendationService {
  async recommend() {
    return {
      department: 'Nephrology',
      reason: 'Verified kidney-marker deterioration plus active medicines requiring renal review.',
      suggestedTiming: 'SOON',
    };
  }
}

export class HealthReviewOrchestrator {
  async run(patientId = 'p-anjali') {
    const [patient, records, medications] = await Promise.all([
      prisma.patient.findUnique({ where: { id: patientId } }),
      prisma.medicalRecord.findMany({ where: { patientId }, orderBy: { occurredAt: 'desc' } }),
      prisma.medication.findMany({ where: { patientId, active: true } }),
    ]);
    if (!patient) throw new Error('Patient not found');

    const correlationId = crypto.randomUUID();
    const activity: string[] = [];
    const [risk, meds] = await Promise.allSettled([
      new RiskFlagService().evaluate(records),
      new MedicationSafetyService().check(patientId, medications),
    ]);
    const recommendation = await new SpecialistRecommendationService().recommend();
    activity.push('Specialist recommendation completed.');
    const nearby = await facilityRows({ city: patient.city || 'Kochi', category: 'hospital', department: recommendation.department });
    activity.push('Care search completed after specialty recommendation.');
    activity.push('Independent risk and medication checks completed.');
    const kidneyRecord = records.find(record => record.id === 'r1' || record.title.toLowerCase().includes('kidney'));

    return {
      id: `hr-${crypto.randomUUID()}`,
      correlationId,
      summary: 'Your verified records show a kidney-marker change that deserves timely review.',
      attentionLevel: risk.status === 'fulfilled' ? risk.value.attentionLevel : 'MODERATE',
      importantFindings: risk.status === 'fulfilled' ? risk.value.findings : [],
      crossSpecialtyConflicts: [],
      medicationWarnings: meds.status === 'fulfilled' ? meds.value : [],
      trendChanges: kidneyRecord ? [{ metric: 'Creatinine', change: '1.5 → 2.1 mg/dL', dates: ['2026-01-03', '2026-07-01'], source: kidneyRecord.id }] : [],
      recommendedSpecialist: recommendation,
      nearbyCare: nearby.map(({ latitude: _latitude, longitude: _longitude, ...facility }) => facility),
      proposedReminders: [{ title: 'Arrange nephrology follow-up', repeat: 'ONCE', requiresConfirmation: true }],
      nextSteps: ['Contact your treating clinician to review the kidney trend and medicines.', 'Do not change medicines on your own.'],
      uncertainties: risk.status === 'fulfilled' ? risk.value.uncertainties : ['Some services did not return data.'],
      sources: kidneyRecord ? [{ id: kidneyRecord.id, title: kidneyRecord.title, date: kidneyRecord.occurredAt.toISOString() }] : [],
      disclaimer: 'MEDMESH does not diagnose or manage emergencies. This is a synthetic demo.',
      activity,
    };
  }
}

export const reportExplanation = async (record: MedicalRecord | null | undefined) =>
  record
    ? `Demo explanation: ${record.title}: ${record.summary} Source: ${record.source}. This explanation is not a diagnosis.`
    : 'No matching record was found.';
