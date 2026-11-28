# Thai Legends Online - Cloud Auth & Server Gateway

Lightweight Node.js gateway for Render Free Web Service (Node 20+ zero-dependency):
- `/healthz` - Service health status
- `/api/servers` - Live server & channel list (`สุวรรณภูมิ`, `หิมพานต์`)
- `/api/auth/register` & `/api/auth/login` - Account registration & authentication (`scrypt` + HMAC token)
- `/api/characters` - Cloud character slot persistence

## Deploy on Render (Free)
- **Runtime:** `Node`
- **Build Command:** `node -v`
- **Start Command:** `node server_gateway.mjs`
- **Instance Type:** `Free`
