# Hospital tools

Live hospital data for the AI: read-only tools over the clinical database (who is on duty, a doctor's schedule, free appointment times, who is away, how many people are waiting, clinic locations), the assistant that lets the AI use them, and the same tools as an MCP server.

**Rule:** Tools are read-only and never return anything about a patient (no names, phone numbers, visits or reasons). The AI service never touches the clinical database: it asks for tools, they run here, and their results go back to it. New tools go in `tools.ts` so the chatbot, the patient assistant and MCP all get them.

## Files

- `tools.ts`: the tool list (name, bilingual source title, description, which of the shared parameters `department`, `doctor`, `date`, `date_to`, `days`, `limit` it takes, and who may use it), the parameters' meaning, and each tool's JSON input schema for MCP.
- `hospital-tools.service.ts`: runs a tool: checks its parameters (bad input comes back as `{ error }` the model can act on), resolves department names (English or Arabic, part of a name or a word of it) and doctor names (part of the name, "Dr." ignored), and queries open slots, absences (never the reason), today's checked-in visits (counts only) and clinics. Days are Cairo days and times Cairo HH:MM; at most 40 rows.
- `hospital-assistant.service.ts`: the hospital-information assistant with live data. Sends the question, today's Cairo date, the clinical departments and this audience's tools to the AI service; if the AI asks for tools (at most 3), runs them and sends the results back. An answer naming a doctor the tools didn't return becomes "I don't have that information". Used by the admin chatbot (`admin-reporting`, which also accepts a statistics query) and the patient assistant (`appointments`). Test: `hospital-assistant.service.spec.ts`.
- `assistant-answer.ts`: the answer shape (`ChatbotAnswer`) and its check, and the AI's internal "run these tools" reply.
- `mcp.controller.ts`: `POST /mcp`, the tools over the Model Context Protocol (Streamable HTTP, stateless, JSON responses: `initialize`, `ping`, `tools/list`, `tools/call`; notifications get 202), admins only, behind the gateway's login; `GET /mcp` is 405 (no stream).
- `hospital-tools.module.ts`: provides the tools and the assistant, and registers the MCP endpoint.

Database regressions (every tool, no patient data in any result, bad input, MCP for admins only): `test/hospital-tools.e2e-spec.ts`.
