# 345 Rage-Shake Bug Report Backend

A small, portable Node.js service for the **345** iOS app. It receives a rage-shake report, stores an optional JPEG screenshot in [`BetterLivingApps/345`](https://github.com/BetterLivingApps/345), creates a GitHub issue, and returns the issue number and URL to the app.

The GitHub token stays on the server. It is never returned to or embedded in the iOS client.

## API

### `GET /health`

Returns:

```json
{ "status": "ok" }
```

### `POST /api/bug-report`

Request body:

```json
{
  "description": "The Fast timer disappeared after switching tabs",
  "screenshotBase64": "/9j/4AAQSkZJRgABAQ...",
  "appVersion": "2026.08.22",
  "build": "1024",
  "iOSVersion": "26.5",
  "device": "iPhone 17 Pro",
  "tab": "Fast",
  "timestamp": "2026-08-22T17:24:00Z"
}
```

`screenshotBase64` is optional. It may be raw JPEG base64 or a `data:image/jpeg;base64,...` URL. Screenshots are limited to 8 MB; request bodies are limited to 12 MB.

Success (`201`):

```json
{
  "issueNumber": 43,
  "issueUrl": "https://github.com/BetterLivingApps/345/issues/43",
  "screenshotUrl": "https://raw.githubusercontent.com/BetterLivingApps/345/main/bug-reports/screenshots/example.jpg"
}
```

### Example request

Replace the screenshot expression with a JPEG path available on your machine:

```bash
curl -X POST http://localhost:3000/api/bug-report \
  -H 'Content-Type: application/json' \
  --data "$(jq -n \
    --arg description 'The Fast timer disappeared after switching tabs' \
    --arg screenshotBase64 "$(base64 < screenshot.jpg | tr -d '\\n')" \
    --arg appVersion '2026.08.22' \
    --arg build '1024' \
    --arg iOSVersion '26.5' \
    --arg device 'iPhone 17 Pro' \
    --arg tab 'Fast' \
    --arg timestamp "$(date -u +%FT%TZ)" \
    '{description:$description,screenshotBase64:$screenshotBase64,appVersion:$appVersion,build:$build,iOSVersion:$iOSVersion,device:$device,tab:$tab,timestamp:$timestamp}')"
```

## GitHub token

Create a **fine-grained personal access token** in GitHub:

1. Open **Settings → Developer settings → Personal access tokens → Fine-grained tokens**.
2. Set the resource owner to `BetterLivingApps`.
3. Limit repository access to **Only select repositories → 345**.
4. Grant repository permissions:
   - **Issues: Read and write**
   - **Contents: Read and write**
   - Metadata read access is added automatically.
5. Give it a short expiration and rotate it periodically.
6. Store it in the host's secret/environment-variable manager as `GITHUB_BUG_REPORT_TOKEN`.

Do not add the token to `.env.example`, source control, an iOS Info.plist, build settings, logs, or client code.

> `Contents: write` is needed only because screenshots are committed to the repository. A future object-storage implementation could remove that permission.

## Configuration

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `GITHUB_BUG_REPORT_TOKEN` | Yes | — | Fine-grained GitHub PAT |
| `PORT` | No | `3000` | HTTP port |
| `GITHUB_REPOSITORY` | No | `BetterLivingApps/345` | Destination owner/repository |
| `GITHUB_BRANCH` | No | `main` | Branch used for screenshot uploads |
| `CORS_ORIGIN` | No | `*` | Allowed browser origin; native iOS requests do not rely on CORS |

## Local development

Node.js 20 or newer is required.

```bash
cp .env.example .env
# Add the token to .env; never commit it.
set -a; source .env; set +a
npm install
npm start
```

Check it:

```bash
curl http://localhost:3000/health
```

## Docker

```bash
docker build -t 345-bug-report-backend .
docker run --rm -p 3000:3000 \
  -e GITHUB_BUG_REPORT_TOKEN='github_pat_...' \
  345-bug-report-backend
```

The image runs as the unprivileged `node` user.

## Deployment

This is a standard Node HTTP service and does not depend on a specific host.

### Railway

1. Create a project from this GitHub repository.
2. Add `GITHUB_BUG_REPORT_TOKEN` under Variables.
3. Railway detects `npm start`; expose the generated domain.

### Fly.io

```bash
fly launch --no-deploy
fly secrets set GITHUB_BUG_REPORT_TOKEN='github_pat_...'
fly deploy
```

Fly sets `PORT`; otherwise configure the service's internal port as `3000`.

### Vercel

Vercel is optimized for serverless handlers rather than long-running Express servers. Deploy this repository through an Express-compatible Vercel adapter, or move the route into an `api/bug-report.js` function. Add the token in **Project Settings → Environment Variables**. Railway, Fly.io, Render, or Docker is the simplest unchanged deployment path.

### Hatch

Create a fullstack web artifact from this API and set `GITHUB_BUG_REPORT_TOKEN` in the artifact's server-side secret storage. Point the iOS client at its hosted `/api/bug-report` endpoint. Keep this repository as the portable source of truth and mirror backend changes between the artifact and this repo.

### Other hosts

Render, Cloud Run, ECS, Kubernetes, a VPS, or any platform capable of running the Docker image will work. Set the token through the platform's secret manager and expose the configured port over HTTPS.

## Operational notes

- The endpoint allows 20 report attempts per IP every 15 minutes.
- GitHub API failures return a generic message to clients; detailed responses are written only to server logs.
- Screenshot commits include `[skip ci]`, but GitHub Actions behavior depends on workflow configuration. It is still recommended to add `bug-reports/screenshots/**` to the 345 repository workflow's `paths-ignore`.
- Use HTTPS in every non-local deployment.
- If the app is distributed beyond a trusted internal group, add stronger request authentication/attestation (for example App Attest) and server-side abuse controls. A static API key embedded in the app is not a strong security boundary.
