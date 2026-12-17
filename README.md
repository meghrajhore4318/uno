# UNO Arena

A real-time online multiplayer UNO game built with Express, Socket.IO, vanilla JavaScript, and responsive CSS.

## Features

- 6-character private room codes
- Real-time public matchmaking and private rooms
- 2–10 player lobby, host controls, host migration
- Authoritative server-side UNO rules
- Private hands; only each player's own cards are sent
- Skip, Reverse, Draw Two, Wild, Wild Draw Four
- UNO calls, UNO catch penalties, Wild Draw Four challenge
- Chat, emoji reactions, draw pile, turn timer, reconnection tokens
- Rematches, JSON profile/stat persistence, responsive mobile/desktop UI
- Host removal, disconnect handling, and lobby settings

## Run locally

```powershell
npm install
copy .env.example .env
npm start
```

Open `http://localhost:3000`. Open the URL on another browser or device (use the LAN/server URL for network play). Create or join a room with the same 6-character code.

## Tests

```powershell
npm test
```

## Database

Profiles and match statistics are persisted in `server/data/uno.json` by default. Configure `DATABASE_PATH` to use another local JSON file. The JSON store is suitable for single-instance deployments. For multi-instance production, replace `server/src/database.js` with Supabase/PostgreSQL and use a Socket.IO Redis adapter.

## Environment

- `PORT`: HTTP and Socket.IO port
- `CLIENT_URL`: allowed production origin; omit locally
- `TURN_TIMEOUT_MS`: default turn timeout
- `DATABASE_PATH`: profile and statistics file path

## Deployment

Deploy the repository to Render or Railway as a Node web service:

1. Set the start command to `npm start`.
2. Set `PORT` using the platform's assigned port or `3000`.
3. Set `CLIENT_URL` to the public HTTPS origin.
4. Add persistent disk storage mounted at the directory containing `DATABASE_PATH`.
5. Use sticky sessions or a Redis Socket.IO adapter if scaling to multiple instances.

For Vercel, deploy the `public/` client separately and point it at the public backend. Configure the backend origin in CORS/`CLIENT_URL`; Vercel alone is not used for the Socket.IO server process.

This repository intentionally does not contain deployment credentials. Generate a public URL by deploying it with your chosen provider.
