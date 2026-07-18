import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

type Tool = {
  name: string;
  endpoint: string;
  classification: 'read' | 'write';
  roles: string[];
  consent: string;
  confirmation: boolean;
};

const handoffPath = new URL('../nitrostack-handoff/tool-contracts.json', import.meta.url);
const openApiPath = new URL('../nitrostack-handoff/openapi.yaml', import.meta.url);
const contracts = JSON.parse(readFileSync(handoffPath, 'utf8')) as { defaults: Record<string, unknown>; tools: Tool[] };
const openApi = readFileSync(openApiPath, 'utf8');

describe('NitroStack handoff contract', () => {
  it('keeps the complete proposed tool catalogue with inherited safety metadata', () => {
    expect(contracts.tools).toHaveLength(68);
    expect(new Set(contracts.tools.map(tool => tool.name)).size).toBe(68);
    expect(contracts.defaults).toMatchObject({ timeoutMs: 10_000 });
    expect(contracts.defaults).toHaveProperty('authentication');
    expect(contracts.defaults).toHaveProperty('inputSchema');
    expect(contracts.defaults).toHaveProperty('outputSchema');
    expect(contracts.defaults).toHaveProperty('errors');
    expect(contracts.defaults).toHaveProperty('audit');
  });

  it('maps every tool to a documented REST operation and preserves consent metadata', () => {
    for (const tool of contracts.tools) {
      const [method, endpoint] = tool.endpoint.split(' ', 2);
      const route = endpoint
        .replace(/ then .*$/, '')
        .replace(/\?.*$/, '')
        .replace(/\{[^}]+\}/g, '{id}');

      expect(['GET', 'POST', 'PATCH', 'DELETE']).toContain(method);
      expect(openApi).toContain(`  ${route}:`);
      expect(['read', 'write']).toContain(tool.classification);
      expect(tool.roles.length).toBeGreaterThan(0);
      expect(tool.consent.trim()).not.toHaveLength(0);
      expect(typeof tool.confirmation).toBe('boolean');
    }
  });
});
