# MEDMESH → NitroStack handoff

This directory intentionally describes an MCP-ready REST/service boundary; it does **not** implement MCP. Use [`openapi.yaml`](openapi.yaml) for operation discovery and [`tool-contracts.json`](tool-contracts.json) for proposed tool semantics.

`tool-contracts.json.defaults` applies to every tool unless that tool overrides a value. Each tool entry provides its endpoint, read/write classification, permitted roles, consent rule, and confirmation requirement; the inherited contract supplies authentication, JSON-schema envelope, timeout, error taxonomy, audit behavior, and an envelope example. Future MCP implementation should preserve these defaults and refine tool-specific input/output schemas alongside the REST endpoint whenever an endpoint changes.

## Authentication, consent and errors

Forward the human caller’s `Authorization: Bearer <session-token>` (or secure session cookie). Never use an administrator token as a substitute for a patient. The backend enforces role, patient scope, consent and confirmation. Successful responses are `{ ok: true, data, correlationId }`; safe failures are `{ ok: false, error: { code, message, correlationId } }`. Do not log medical document text, IP, GPS, credentials, PINs, or tokens.

Read tools require their declared clinical/location/admin consent. Write tools must first obtain a human confirmation wherever `confirmation: true`; the connector should call the endpoint only after that confirmation. Reminder proposal is a read-like draft; reminder confirmation performs the write. Appointment and medicine-order requests remain `REQUESTED` / `DEMO_REQUESTED` until a real downstream system changes state.

## Calling pattern

1. Authenticate the human caller with `/api/auth/me`.
2. Select the tool contract and validate input against its JSON-schema default plus documented endpoint request field names.
3. Send a correlation ID; preserve the response correlation ID in the tool result.
4. Render facts, warnings, source citations and uncertainties separately. Never state that a result diagnoses, books, dispenses, dispatches, or verifies something it does not.
5. For health review, consume its safe `activity` trace only; do not request or fabricate reasoning traces.

## Examples

```bash
curl -X POST http://localhost:3000/api/health-review -H 'Authorization: Bearer TOKEN'
curl 'http://localhost:3000/api/location/healthcare?department=Nephrology' -H 'Authorization: Bearer TOKEN'
curl -X POST http://localhost:3000/api/reminders/propose -H 'Content-Type: application/json' -H 'Authorization: Bearer TOKEN' -d '{"title":"Arrange nephrology follow-up","repeat":"ONCE"}'
```

The provider layer is synthetic (`DemoKochiGeo`, `DemoPlaces`, `DemoLlmProvider` and demo document extraction). It exposes no real availability, blood stock, ambulance dispatch, pharmacy fulfilment, OCR guarantee, or clinical AI. A future connector must call these REST/service operations, not replicate the deterministic medical logic.
