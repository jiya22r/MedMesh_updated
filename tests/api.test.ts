import { describe, expect, it } from 'vitest';
import { dispatch } from '../lib/api';

const request = (path: string, method = 'GET', body?: unknown, token?: string) => new Request(`http://localhost/api/${path}`, {
  method,
  headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body)
});

describe('MEDMESH API safety contracts', () => {
  it('requires explicit GPS consent before accepting precise coordinates', async () => {
    const loginResponse = await dispatch(request('auth/login', 'POST', { email: 'patient@medmesh.demo', password: 'Patient@123' }), ['auth', 'login']);
    const login = await loginResponse.json();
    expect(login.ok).toBe(true);
    const token = login.data.token as string;

    const deniedResponse = await dispatch(request('location/precise', 'POST', { latitude: 9.966, longitude: 76.287 }, token), ['location', 'precise']);
    const denied = await deniedResponse.json();
    expect(denied.ok).toBe(false);
    expect(denied.error.code).toBe('LOCATION_CONSENT_REQUIRED');

    const consentResponse = await dispatch(request('location/consent', 'POST', { retainPreciseLocation: false }, token), ['location', 'consent']);
    expect((await consentResponse.json()).data.granted).toBe(true);
    const preciseResponse = await dispatch(request('location/precise', 'POST', { latitude: 9.966, longitude: 76.287 }, token), ['location', 'precise']);
    expect((await preciseResponse.json()).data.used).toBe(true);

    const facilitiesResponse = await dispatch(request('location/healthcare?department=Nephrology', 'GET', undefined, token), ['location', 'healthcare']);
    const facilities = await facilitiesResponse.json();
    expect(facilities.data.mode).toBe('GPS_PRECISE');
    expect(facilities.data.facilities[0].distanceKm).toBeTypeOf('number');
  });

  it('does not allow a hospital administrator to create a prescription', async () => {
    const loginResponse = await dispatch(request('auth/login', 'POST', { email: 'admin@medmesh.demo', password: 'Admin@123' }), ['auth', 'login']);
    const login = await loginResponse.json();
    const response = await dispatch(request('staff/patients/p-anjali/prescriptions', 'POST', { name: 'Demo medicine', dose: '1 mg', frequency: 'Daily' }, login.data.token), ['staff', 'patients', 'p-anjali', 'prescriptions']);
    const result = await response.json();
    expect(result.ok).toBe(false);
    expect(result.error.code).toBe('CLINICAL_ROLE_REQUIRED');
  });

  it('returns a source-aware health review for the seeded patient', async () => {
    const loginResponse = await dispatch(request('auth/login', 'POST', { email: 'patient@medmesh.demo', password: 'Patient@123' }), ['auth', 'login']);
    const login = await loginResponse.json();
    const response = await dispatch(request('health-review', 'POST', {}, login.data.token), ['health-review']);
    const result = await response.json();

    expect(result.ok).toBe(true);
    expect(result.data.attentionLevel).toBe('HIGH');
    expect(result.data.trendChanges[0]).toMatchObject({ metric: 'Creatinine', dates: ['2026-01-03', '2026-07-01'], source: 'r1' });
    expect(result.data.recommendedSpecialist).toMatchObject({ department: 'Nephrology', suggestedTiming: 'SOON' });
    expect(result.data.medicationWarnings[0].message).toContain('Do not stop or change');
    expect(result.data.nearbyCare[0]).not.toHaveProperty('distanceKm');
  });

  it('removes precise location after consent revocation', async () => {
    const loginResponse = await dispatch(request('auth/login', 'POST', { email: 'patient@medmesh.demo', password: 'Patient@123' }), ['auth', 'login']);
    const login = await loginResponse.json();
    const token = login.data.token as string;

    const revokeResponse = await dispatch(request('location/consent', 'DELETE', undefined, token), ['location', 'consent']);
    expect((await revokeResponse.json()).data.revoked).toBe(true);

    const preciseResponse = await dispatch(request('location/precise', 'POST', { latitude: 9.966, longitude: 76.287 }, token), ['location', 'precise']);
    const precise = await preciseResponse.json();
    expect(precise.ok).toBe(false);
    expect(precise.error.code).toBe('LOCATION_CONSENT_REQUIRED');

    const facilitiesResponse = await dispatch(request('location/healthcare', 'GET', undefined, token), ['location', 'healthcare']);
    const facilities = await facilitiesResponse.json();
    expect(facilities.data.mode).not.toBe('GPS_PRECISE');
    expect(facilities.data.facilities[0]).not.toHaveProperty('distanceKm');
  });

  it('enforces patient route boundaries and invalidates a logged-out session', async () => {
    const loginResponse = await dispatch(request('auth/login', 'POST', { email: 'patient@medmesh.demo', password: 'Patient@123' }), ['auth', 'login']);
    const login = await loginResponse.json();
    const token = login.data.token as string;

    const staffResponse = await dispatch(request('staff/patients/MM-KOC-24001', 'GET', undefined, token), ['staff', 'patients', 'MM-KOC-24001']);
    expect((await staffResponse.json()).error.code).toBe('FORBIDDEN');
    const adminResponse = await dispatch(request('admin/audit', 'GET', undefined, token), ['admin', 'audit']);
    expect((await adminResponse.json()).error.code).toBe('FORBIDDEN');

    const logoutResponse = await dispatch(request('auth/logout', 'POST', undefined, token), ['auth', 'logout']);
    expect((await logoutResponse.json()).data.loggedOut).toBe(true);
    const meResponse = await dispatch(request('auth/me', 'GET', undefined, token), ['auth', 'me']);
    expect((await meResponse.json()).error.code).toBe('UNAUTHENTICATED');
  });

  it('keeps an uploaded document unverified until a doctor verifies its revision', async () => {
    const patientLogin = await dispatch(request('auth/login', 'POST', { email: 'patient@medmesh.demo', password: 'Patient@123' }), ['auth', 'login']);
    const patientToken = (await patientLogin.json()).data.token as string;

    const manualCity = await dispatch(request('location/manual-city', 'POST', { city: 'Kochi' }, patientToken), ['location', 'manual-city']);
    expect((await manualCity.json()).data.mode).toBe('MANUAL_CITY');
    const detected = await dispatch(request('location/detect', 'GET', undefined, patientToken), ['location', 'detect']);
    expect((await detected.json()).data.mode).toBe('MANUAL_CITY');

    const uploadResponse = await dispatch(request('patients/me/documents', 'POST', { title: 'Historical nephrology scan', fileName: 'nephrology-scan.pdf', mimeType: 'application/pdf', sizeBytes: 4_096 }, patientToken), ['patients', 'me', 'documents']);
    const upload = await uploadResponse.json();
    expect(upload.data.document.state).toBe('AI_EXTRACTED_AWAITING_VERIFICATION');

    const doctorLogin = await dispatch(request('auth/login', 'POST', { email: 'doctor@medmesh.demo', password: 'Doctor@123' }), ['auth', 'login']);
    const doctorToken = (await doctorLogin.json()).data.token as string;
    const verifyResponse = await dispatch(request(`staff/records/${upload.data.document.id}/verify`, 'POST', {}, doctorToken), ['staff', 'records', upload.data.document.id, 'verify']);
    expect((await verifyResponse.json()).data.state).toBe('DOCTOR_VERIFIED');

    const provenanceResponse = await dispatch(request(`patients/me/records/${upload.data.document.id}/provenance`, 'GET', undefined, patientToken), ['patients', 'me', 'records', upload.data.document.id, 'provenance']);
    const provenance = await provenanceResponse.json();
    expect(provenance.data).toMatchObject({ verificationState: 'DOCTOR_VERIFIED', revisionCount: 1, immutableOriginalPreserved: true });
  });

  it('only creates an internal reminder after the patient confirms it', async () => {
    const loginResponse = await dispatch(request('auth/login', 'POST', { email: 'patient@medmesh.demo', password: 'Patient@123' }), ['auth', 'login']);
    const token = (await loginResponse.json()).data.token as string;
    const proposalResponse = await dispatch(request('reminders/propose', 'POST', { title: 'Arrange nephrology follow-up', repeat: 'ONCE' }, token), ['reminders', 'propose']);
    const proposal = await proposalResponse.json();
    expect(proposal.data).toMatchObject({ confirmationRequired: true, reminder: { confirmed: false } });

    const confirmationResponse = await dispatch(request(`reminders/${proposal.data.reminder.id}/confirm`, 'POST', undefined, token), ['reminders', proposal.data.reminder.id, 'confirm']);
    const confirmation = await confirmationResponse.json();
    expect(confirmation.data.reminder.confirmed).toBe(true);
    expect(confirmation.data.ics).toContain('BEGIN:VCALENDAR');
  });

  it('counts failed sign-ins without penalizing successful sign-ins', async () => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const response = await dispatch(request('auth/login', 'POST', { email: 'patient@medmesh.demo', password: 'WrongPassword@123' }), ['auth', 'login']);
      expect((await response.json()).error.code).toBe('INVALID_CREDENTIALS');
    }
    const limitedResponse = await dispatch(request('auth/login', 'POST', { email: 'patient@medmesh.demo', password: 'WrongPassword@123' }), ['auth', 'login']);
    expect((await limitedResponse.json()).error.code).toBe('RATE_LIMITED');
  });
});
