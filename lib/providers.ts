import type { Facility } from './domain';
import { mkdir, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

/** External integrations are intentionally isolated from clinical policy. */
export interface IpGeolocationProvider {
  locate(input: { ip: string; trustedProxy: boolean }): Promise<{ city?: string; mode: 'IP_APPROXIMATE' | 'MANUAL_CITY_REQUIRED'; provider: string }>;
}
export interface PlacesProvider {
  search(input: { city: string; category?: string; department?: string }): Promise<Facility[]>;
}
export interface RoutingProvider {
  distanceKm(input: { from: { latitude: number; longitude: number }; to: { latitude: number; longitude: number } }): Promise<number>;
}
export interface DrugInformationProvider {
  interactionWarnings(input: { medicines: string[] }): Promise<Array<{ medicines: string[]; severity: 'LOW' | 'MODERATE' | 'HIGH'; evidence: string }>>;
}
export interface NotificationProvider {
  deliver(input: { userId: string; title: string; body: string }): Promise<{ accepted: boolean; provider: string }>;
}
export interface CalendarProvider {
  exportIcs(input: { title: string; at: string }): Promise<{ contentType: 'text/calendar'; content: string }>;
}
export interface DocumentAnalysisProvider {
  extract(input: { fileName: string; mimeType: string }): Promise<{ text: string; fields: Array<{ name: string; value: string }>; recordType: string; department: string; provider: string }>;
}
export interface LlmProvider {
  explain(input: { text: string }): Promise<string>;
}
export interface StorageProvider {
  store(input: { bytes: Uint8Array; fileName: string; mimeType: string }): Promise<{ storageKey: string; provider: string }>;
}

export const haversineKm = (a: number, b: number, c: number, d: number) => {
  const radians = (v: number) => v * Math.PI / 180;
  const latitudeDelta = radians(c - a);
  const longitudeDelta = radians(d - b);
  const h = Math.sin(latitudeDelta / 2) ** 2 + Math.cos(radians(a)) * Math.cos(radians(c)) * Math.sin(longitudeDelta / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
};

export const demoCalendar: CalendarProvider = {
  async exportIcs({ title, at }) {
    const timestamp = at.replace(/[-:.]/g, '').slice(0, 15);
    return { contentType: 'text/calendar', content: `BEGIN:VCALENDAR\nVERSION:2.0\nBEGIN:VEVENT\nSUMMARY:${title.replace(/[\r\n]/g, ' ')}\nDTSTART:${timestamp}Z\nEND:VEVENT\nEND:VCALENDAR` };
  }
};
export const demoNotifications: NotificationProvider = { async deliver() { return { accepted: true, provider: 'DemoNotificationProvider' }; } };
export const demoDocumentAnalysis: DocumentAnalysisProvider = {
  async extract({ fileName }) { return { text: '', fields: [], recordType: 'DOCUMENT', department: 'General Medicine', provider: 'DemoDocumentExtractor (no OCR values invented)' }; }
};
export const demoDrugInformation: DrugInformationProvider = { async interactionWarnings() { return []; } };
export const localStorageProvider: StorageProvider = {
  async store({ bytes, fileName }) {
    const directory = join(process.cwd(), 'data', 'uploads');
    await mkdir(directory, { recursive: true });
    const extension = extname(fileName).toLowerCase();
    const storageKey = `${crypto.randomUUID()}${extension}`;
    await writeFile(join(directory, storageKey), bytes);
    return { storageKey, provider: 'LocalDevelopmentStorage' };
  }
};
