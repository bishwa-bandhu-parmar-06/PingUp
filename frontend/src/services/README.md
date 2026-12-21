# services/

Swap points for the real backend (next phase):

| File | Today | Next |
| --- | --- | --- |
| `transport.ts` | `mockTransport` fakes pending → sent → delivered → read with timers | `socketTransport` over Socket.io (`message:send`, `message:delivered`, `message:read`) |
| _(add)_ `storage.ts` | messages live in memory (`src/store`) | `expo-sqlite` outbox + message cache so the offline queue survives restarts |
| _(add)_ `api.ts` | mock data in `src/data` | REST calls to the Express API (auth, chats, contacts) backed by PostgreSQL |

The store (`src/store/AppStore.tsx`) only talks to the `MessageTransport` interface, so switching from mock to Socket.io is a one-line change there.
