import { z } from 'zod';

export const Roles = ['PATIENT', 'DOCTOR', 'HOSPITAL_ADMINISTRATOR', 'SYSTEM_ADMINISTRATOR'] as const;
export type Role = typeof Roles[number];
export const RecordStates = ['DOCTOR_VERIFIED', 'HOSPITAL_UPLOADED', 'PATIENT_UPLOADED_UNVERIFIED', 'AI_EXTRACTED_AWAITING_VERIFICATION', 'IMPORTED_EXTERNAL', 'AI_EXPLANATION_NOT_CLINICAL_RECORD'] as const;
export type RecordState = typeof RecordStates[number];
export type Attention = 'LOW' | 'MODERATE' | 'HIGH' | 'EMERGENCY';
export const loginSchema = z.object({ email: z.string().email(), password: z.string().min(8) });
export const registerSchema = z.object({ fullName: z.string().min(2).max(100), email: z.string().email(), password: z.string().min(8), registrationNumber: z.string().min(3).max(32) });
export const profileSchema = z.object({
  fullName: z.string().min(2).max(100).optional(),
  dob: z.string().date().optional(), sex: z.enum(['Female', 'Male', 'Intersex', 'Prefer not to say']).optional(),
  city: z.string().min(2).max(80).optional(), bloodGroup: z.enum(['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-', 'Unknown']).optional(),
  address: z.string().max(300).optional(), occupation: z.string().max(120).optional(),
  emergencyContact: z.string().max(160).optional(), accessibilityNeeds: z.string().max(500).optional(),
  communicationPreference: z.enum(['EMAIL', 'SMS', 'IN_APP']).optional(),
  sensitiveRecordPin: z.string().regex(/^\d{4,8}$/).optional()
});
export const reminderSchema = z.object({ title: z.string().min(2).max(140), at: z.string().datetime().optional(), repeat: z.enum(['DAILY', 'WEEKLY', 'ONCE']).default('DAILY') });
export const appointmentSchema = z.object({ hospitalId: z.string().min(1), department: z.string().min(2), preferredAt: z.string().datetime().optional(), note: z.string().max(500).optional() });
export const locationConsentSchema = z.object({ retainPreciseLocation: z.boolean().default(false) });
export const preciseLocationSchema = z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) });
export const manualCitySchema = z.object({ city: z.string().min(2).max(80) });
export const recordSchema = z.object({ type: z.string().min(2), title: z.string().min(2), department: z.string().min(2), summary: z.string().min(2), occurredAt: z.string().datetime().optional() });
export const prescriptionSchema = z.object({ name: z.string().min(2), dose: z.string().min(1), frequency: z.string().min(1), route: z.string().default('Oral'), renalCaution: z.boolean().default(false) });
export const documentMetadataSchema = z.object({ title: z.string().min(2).max(120), fileName: z.string().min(1).max(180), mimeType: z.enum(['application/pdf', 'image/png', 'image/jpeg']), sizeBytes: z.number().int().positive().max(10 * 1024 * 1024), department: z.string().min(2).max(80).optional() });
export const correctionRequestSchema = z.object({ recordId: z.string().min(1), detail: z.string().min(5).max(1000) });
export const appointmentStatusSchema = z.object({ status: z.enum(['REQUESTED', 'CONFIRMED', 'COMPLETED', 'CANCELLED']) });
export const medicineOrderSchema = z.object({ medicationId: z.string().min(1), quantity: z.number().int().min(1).max(90), preference: z.enum(['DELIVERY', 'PICKUP']) });
export const reportAnalysisSchema = z.object({ recordId: z.string().min(1) });
export const hospitalSchema = z.object({ name: z.string().min(2).max(160), city: z.string().min(2).max(80) });
export const departmentSchema = z.object({ name: z.string().min(2).max(80) });
export const staffMembershipSchema = z.object({ userId: z.string().min(1), hospitalId: z.string().min(1), department: z.string().max(80).optional() });
export const accountStatusSchema = z.object({ status: z.enum(['ACTIVE', 'DISABLED']) });

export interface ApiError { code: string; message: string; correlationId: string; details?: unknown }
export type ApiEnvelope<T> = { ok: true; data: T; correlationId: string } | { ok: false; error: ApiError };
export interface SessionUser { id: string; role: Role; email: string; name: string; patientId?: string; hospitalId?: string }
export interface RecordItem { id: string; patientId: string; type: string; title: string; department: string; occurredAt: string; state: RecordState; summary: string; author: string; hospital: string; source: string; revisions: number }
export interface Facility { id: string; name: string; category: string; city: string; latitude: number; longitude: number; departments: string[]; emergency: boolean; wheelchair?: boolean; twentyFourHours?: boolean; phone: string; verification: 'VERIFIED' | 'COMMUNITY_LISTED'; stockStatus?: 'UNKNOWN'; distanceKm?: number }
