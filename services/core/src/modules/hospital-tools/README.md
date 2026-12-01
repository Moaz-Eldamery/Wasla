# Hospital tools

Role-scoped live hospital data for the AI: read-only tools over the clinical database, the assistant that lets the AI use them, and the admin-safe subset as an MCP server.

**Rule:** Common tools return doctor, schedule, availability, queue-count and location data. Admins additionally get aggregate patient counts only. Patient-self tools are fixed to the authenticated patient by the core and may return only their appointments, current journey, released results/approved explanations and patient-facing visit summaries, with direct identifiers removed. They never accept a patient ID, return another patient/dependent, raw clinical notes or unreleased results. The AI service never touches the clinical database. New tools go in `tools.ts`; audience declarations determine whether the admin chatbot, patient assistant or admin MCP can see them.

## Files

- `tools.ts`: the tool list (name, bilingual source title, description, which of the shared parameters `department`, `doctor`, `date`, `date_to`, `days`, `limit` it takes, and who may use it), the parameters' meaning, and each tool's JSON input schema for MCP.
- `hospital-tools.service.ts`: validates and runs each tool. It resolves bilingual department/doctor names and queries the allowed views; patient-self queries always filter on `caller.id`, redact identifiers from free text and write `assistant.self_data.read` to the audit log. Days are Cairo days and times Cairo HH:MM; at most 40 rows.
- `hospital-assistant.service.ts`: sends the question, Cairo day, clinical departments and only this authenticated audience's tools to the AI service; if the AI asks for tools (at most 3), runs them and returns results. Patient-self tools are omitted unless a patient caller is bound. An answer naming an unreturned doctor becomes "I don't have that information". Test: `hospital-assistant.service.spec.ts`.
- `assistant-answer.ts`: the answer shape (`ChatbotAnswer`) and its check, and the AI's internal "run these tools" reply.
- `mcp.controller.ts`: `POST /mcp`, the tools over the Model Context Protocol (Streamable HTTP, stateless, JSON responses: `initialize`, `ping`, `tools/list`, `tools/call`; notifications get 202), admins only, behind the gateway's login; `GET /mcp` is 405 (no stream).
- `hospital-tools.module.ts`: provides the tools and the assistant, and registers the MCP endpoint.

Database regressions (common/admin privacy, patient-self binding and sanitization, bad input, admin-only MCP without self tools): `test/hospital-tools.e2e-spec.ts`.
