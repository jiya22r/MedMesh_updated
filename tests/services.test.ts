import { describe, expect, it } from 'vitest';
import { haversineKm, HealthReviewOrchestrator } from '../lib/services';
describe('MEDMESH deterministic safety services', () => {
  it('calculates zero distance at an identical point', () => expect(haversineKm(9.96, 76.29, 9.96, 76.29)).toBe(0));
  it('returns a sourced kidney trend and safe medication language', async () => { const review = await new HealthReviewOrchestrator().run(); expect(review.attentionLevel).toBe('HIGH'); expect(review.trendChanges[0].dates).toEqual(['2026-01-03', '2026-07-01']); expect(review.medicationWarnings[0].message).toContain('Do not stop or change'); });
  it('waits for specialist recommendation before care access', async () => { const review = await new HealthReviewOrchestrator().run(); expect(review.recommendedSpecialist.department).toBe('Nephrology'); expect(review.nearbyCare.length).toBeGreaterThan(0); expect(review.activity[1]).toContain('after specialty'); });
});
