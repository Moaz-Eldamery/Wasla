# Components (dashboard)

UI pieces shared by more than one role's screens.

**Rule:** No backend calls here. Pages fetch through `src/lib/` and pass data in.

## Files

- `AppShell.tsx`: the frame around every staff screen. The blue top bar holds:
  - the clinic control (from the page) and today's date
  - the language switch
  - the account menu: a role switcher when the user has several screens, and log out
- `DayBook.tsx`: the day as a timetable. Hour labels run down the start edge, each appointment is a row in its hour, and a red "now" line sits at the current Cairo time. The page passes the action at the end of each row. `showDoctor={false}` drops the doctor column, which is used on a doctor's own day. Screen readers get it as a list of hours, each with a list of appointments; the now line sits in its own list item (KAN-31).
- `dayLayout.ts`: the day book's pure layout:
  - **Hour bands:** clinic hours are always shown, and empty hours are kept.
  - **Now line:** where it goes.
  - **Late mark:** a booked patient more than 10 minutes past their time.
  - Test: `dayLayout.test.ts`.
- `QueuePanel.tsx`: who is with the doctor, then the numbered waiting list, with loading, error and empty states. A patient moved to the front (KAN-55) says so, with the reason; `renderWaitingAction` adds a button to each waiting patient (the receptionist's Move to front).
- `StatusChip.tsx`: `StatusChip` shows an appointment's status, with "Late" in red. `TestStatusChip` shows a test's status, with "Ready to review" in amber. `UrgentChip` marks a result the lab flagged as urgent (KAN-56), in words as well as red.
- `NotAllowed.tsx`: what staff see when they open another role's page by URL, with a link to their own screen. The server still refuses the data (403).
- `UpdatedAt.tsx`: when a panel last heard from the server, plus a refresh button.
