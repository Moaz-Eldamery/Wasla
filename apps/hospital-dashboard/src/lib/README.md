# Backend calls (dashboard)

The only code in the dashboard that talks to the backend, always through the gateway.

**Rule:** Pages never call the server directly; they use these files. `api-types.ts` is generated from `contracts/openapi.yaml`, so never edit it by hand.

## Files

- `api.ts`: the fetch wrapper and one function per endpoint the website uses so far (reception, and since KAN-18 the doctor's day, call next, finish, notes, tests, release and the result file; since KAN-19 the lab worklist, start and the multipart result upload; since KAN-20 the admin screens: the assistant `askChatbot`, staff and roles, departments, clinics and assignments, statistics and the audit log; since KAN-28 and KAN-42 the clinic's slots, adding, blocking, opening and cancelling slots, walk-in registration and booking; since KAN-43 the doctor's to-do list, opening any of their visits, and follow-up requests; since KAN-26 `markNoShow`; since KAN-55 `movePatientUp`; since KAN-56 the urgent flag on `uploadTestResult`; since KAN-57 document templates and issued documents; since KAN-58 referrals; since KAN-59 service approvals, for doctors and admins; since KAN-60 repeat visits; since KAN-54 doctor absences and moving bookings). It handles:
  - **Session:** the token lives in sessionStorage, so it ends with the tab.
  - **Errors:** contract errors become `ApiError` with their `code`, and an unreachable server is status 0.
  - **Expired sessions:** a 401 ends the session.
  - **Base URL:** `VITE_API_URL`, default `/api`.
  - Test: `api.test.ts`.
- `api-types.ts`: TypeScript types generated from the contract (`pnpm --filter @wasla/hospital-dashboard generate:api-types`); checked in `lint`.
- `socket.ts`: the live-update connection (KAN-27). `connectLive()` opens Socket.IO through the gateway at `/api/socket.io` with the session (long-polling, so the token goes in the Authorization header, never a URL) and reports each `changed` message and each reconnect after a drop. `session.tsx` uses it while someone is signed in: any change, or coming back, reloads what's on screen. Tests never open it: `test-setup.ts` swaps in the `live` fake from `test-fixtures.ts`. Test: `socket.test.ts` (the address).
