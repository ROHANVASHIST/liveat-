# liveat - Real-time Chat Application

A WhatsApp-like chat application with Google OAuth authentication and Supabase database integration.

## Features

- Real-time messaging via WebSocket
- Google OAuth authentication
- Message history stored in Supabase
- Image file support
- Room creation and management
- User presence indicators
- Digital Brutalism design
- Responsive mobile-friendly UI

## Setup Instructions

### 1. Supabase Setup

1. Go to your Supabase project: https://flfstoclxdykhflawrza.supabase.co
2. Navigate to SQL Editor
3. Run the SQL script from `backend/supabase-schema.sql`
4. This will create:
   - `users` table
   - `rooms` table
   - `messages` table
   - Default rooms (General, Tech Talk, Random)

### 2. Backend Setup

```bash
cd backend
npm install
npm run dev
```

The backend will run on `http://localhost:3001` (configurable via `PORT` in `backend/.env`).

### 3. Frontend Setup

```bash
npm install
npm run dev
```

The frontend will run on `http://localhost:5174`.

### 4. Google OAuth Setup

Configure Google OAuth with the credentials in `backend/.env`:
- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`
- Redirect URI: `http://localhost:3001/api/google/auth/callback`

Make sure these are added to your Google Cloud Console:
1. Go to https://console.cloud.google.com/
2. Navigate to APIs & Services > Credentials
3. Add `http://localhost:3001/api/google/auth/callback` to Authorized redirect URIs
4. Add `http://localhost:5174` to Authorized JavaScript origins

## Usage

1. Open `http://localhost:5174` in your browser
2. Enter your full name OR click "Sign in with Google"
3. Start chatting in real-time!

## Features

- **Real-time messaging**: Messages appear instantly for all users
- **Message history**: All messages are stored in Supabase
- **Room management**: Create custom chat rooms
- **Contact management**: Add contacts for direct messaging
- **Image sharing**: Upload and share images
- **Google OAuth**: Secure authentication with Google
- **Responsive design**: Works on desktop and mobile

## Tech Stack

### Frontend
- React 18 + TypeScript
- Vite
- Tailwind CSS
- shadcn/ui components
- Supabase client
- WebSocket API

### Backend
- Node.js + Express + TypeScript
- WebSocket (ws library)
- Passport.js (Google OAuth)
- Supabase
- Helmet, Morgan, CORS

## Security Model

- **Identity:** Supabase Auth is the single source of truth (email/password, Google OAuth, MFA). The backend exchanges a Supabase access token for an HTTP-only session via `POST /api/auth/session`; the WebSocket sends the same token on join. Passport has been removed.
- **Authorization:** routes that touch user data require an authenticated session; admin endpoints additionally require the caller to be in `ADMIN_EMAILS` or to have `role = 'admin'` on their user row. Ownership is checked before mutating bookmarks, folders, scheduled messages and tasks.
- **Database policies:** apply `backend/supabase-security-hardening.sql` after the base schema to replace the permissive RLS policies. The backend uses the service-role key (bypassing RLS), so server-side checks remain the primary control.
- **Messages:** not end-to-end encrypted. Traffic is protected by TLS, data lives in your Supabase project, and access is gated by authenticated sessions. Legacy client-encrypted messages are decrypted server-side on first read and rewritten as plaintext (`LEGACY_MESSAGE_KEY`).
- **Realtime:** messages are delivered only to connections joined to the same room; other rooms receive a content-free unread notification. Inbound WebSocket payloads are validated before reaching handlers.

## Environment Variables

Copy the examples and fill in your own values:

```bash
cp .env.example .env
cp backend/.env.example backend/.env
```

Frontend `.env`: see `.env.example` (`VITE_BACKEND_URL`, Supabase keys, Agora App ID, encryption key).

Backend `.env`: see `backend/.env.example` (`PORT`, Supabase keys, Google OAuth, session/JWT secrets, encryption keys).

## Database Schema

### users
- id (UUID)
- google_id (TEXT)
- email (TEXT)
- name (TEXT)
- avatar (TEXT)
- created_at (TIMESTAMP)

### rooms
- id (UUID)
- name (TEXT)
- description (TEXT)
- type (TEXT)
- created_at (TIMESTAMP)

### messages
- id (UUID)
- sender_id (TEXT)
- sender_name (TEXT)
- content (TEXT)
- room_id (TEXT)
- message_type (TEXT)
- media_url (TEXT)
- created_at (TIMESTAMP)

## License

MIT
