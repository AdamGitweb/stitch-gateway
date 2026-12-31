# stitch-gateway

A Cloudflare Worker that holds a Google Stitch API key as a Worker secret and calls the Stitch MCP endpoint on behalf of our lanes, so a generation is a repeatable HTTP request instead of a signed-in browser session.

Built 2026-12-31. Runs on the free tier. No KV, no D1, no cron, no other bindings.

## What Stitch actually exposes

- Endpoint: `POST https://stitch.googleapis.com/mcp` — JSON-RPC 2.0 over HTTPS.
- `initialize` and `tools/list` answer without a credential. Tool calls do not.
- Auth that works: `X-Goog-Api-Key: <key from Stitch settings>`.
- Auth that does not work: the browser's signed-in session. A `tools/call` with cookies and `credentials: include` returns 401 `CREDENTIALS_MISSING`, and so does `GET /v1/projects`. The web app does not use this API at all; it calls Google's internal `batchexecute` RPC on `stitch.google.com/_/Nemo/data/batchexecute`.
- A fake key produces `API keys are not supported by this API`, which reads like a policy refusal and is not one. It is what an invalid key returns. The SDK's own comments warn about exactly this.
- 18 tools, including `create_project`, `list_projects`, `list_screens`, `get_screen`, `generate_screen_from_text`, `edit_screens`, `generate_variants`, `download_file` and the design-system tools.
- `generate_screen_from_text` is synchronous but slow: the proof generation below took 48 seconds. The tool's own instructions say to poll `get_screen` every 30s if a call times out, and never to retry a timed-out generation.

## Routes

Every route requires the header `X-Gateway-Token: <GATEWAY_TOKEN>`. Without it the Worker answers 401 and touches nothing, so knowing the address spends nothing.

### POST /generate

Creates a throwaway project when no `projectId` is given, then generates one screen.

Request:

```json
{
  "prompt": "A single mobile screen for a plumbing quote request form ...",
  "title": "throwaway proof",
  "projectId": "6710727466181863961",
  "deviceType": "MOBILE",
  "modelId": "GEMINI_3_8_FLASH",
  "designSystem": "assets/889ef8e401c042b49dd6194221d4b23d"
}
```

Only `prompt` is required. `deviceType` defaults to `MOBILE`; the enum is `MOBILE`, `DESKTOP`, `TABLET`, `AGNOSTIC`. `modelId` is `GEMINI_3_8_FLASH` or `GEMINI_3_5_FLASH_LITE`. `designSystem` reuses an existing system for consistency.

Response (trimmed to the parts a lane needs):

```json
{
  "projectId": "6710727466181863961",
  "created": null,
  "generation": {
    "projectId": "6710727466181863961",
    "sessionId": "14853977813972304761",
    "outputComponents": [
      { "designSystem": { "name": "assets/889ef8e401c042b49dd6194221d4b23d",
                          "designSystem": { "displayName": "Clearflow Trade" } } },
      { "design": { "screens": [ {
          "name": "projects/6710727466181863961/screens/eb7b6dc207ba42bf96ab36b5f015bdb5",
          "title": "Plumbing Quote Request",
          "width": "780", "height": "1768",
          "screenshot": { "name": "projects/6710727466181863961/files/3aaf1d60939d498490880d282df7034c",
                          "downloadUrl": "https://stitch.googleapis.com/v1/projects/.../files/...:download" },
          "htmlCode":   { "name": "projects/6710727466181863961/files/7dc8913cb7dc4c75b8638f7aba79b9d6",
                          "mimeType": "text/html" }
      } ] } },
      { "text": "I've created the Plumbing Quote Request mobile screen ..." },
      { "suggestion": "Add a business name or logo to the header" }
    ]
  }
}
```

The `downloadUrl` fields require credentials and return a JSON wrapper, so fetch the bytes through `GET /file` instead, by resource name.

### GET /screens?projectId=...

`list_screens` for one project. Use this to poll after a generation whose request timed out.

### GET /file?name=projects/{project}/files/{file}

`download_file`. Returns `{ "name": ..., "file": { "html": "..." } }` for HTML, or `{ "file": { "image": "<base64>", "imageMetadata": { "mimeType": "png" } } }` for a screenshot.

### POST /mcp

Narrow passthrough for the other tools:

```json
{ "name": "list_projects", "arguments": { "pageSize": 3 } }
```

## Proof generation

31 Dec 2026, 22:11Z, through the deployed Worker:

- `POST /generate` with the plumbing-quote prompt, `deviceType: MOBILE`, into a fresh throwaway project `6710727466181863961`.
- HTTP 200 in 47.9 seconds.
- One screen returned: "Plumbing Quote Request", 780x1768, with a design system named "Clearflow Trade", plus the agent's text and three follow-up suggestions.
- Screenshot and HTML pulled through `GET /file` and saved in `proof/`.

## Deploying

The Worker was created through the Cloudflare API from a page on `api.cloudflare.com` (same origin, so no CORS preflight), with the API token typed into the page by the vault rather than read anywhere. What it did:

1. `PUT /accounts/{account}/workers/scripts/stitch-gateway` with a multipart body: `metadata` = `{"main_module":"worker.js","compatibility_date":"2026-12-31"}`, and a `worker.js` part holding this file.
2. `PUT /accounts/{account}/workers/scripts/stitch-gateway/secrets` twice, `{"name":"STITCH_API_KEY","text":"...","type":"secret_text"}` and the same for `GATEWAY_TOKEN`.
3. `POST /accounts/{account}/workers/scripts/stitch-gateway/subdomain` with `{"enabled":true}`. Without this the workers.dev hostname resolves but answers `error code: 1042`.

Secrets live only in the Worker. `STITCH_API_KEY` was captured from Stitch settings into a file and never printed; the file was deleted once the secret was set. `GATEWAY_TOKEN` is generated, 48 hex characters, held by our lanes.

## Limits

- Stitch free tier: 400 daily design credits on this account, read from the Stitch settings screen. Nothing in Stitch settings offers more credits or a paid plan, so the ceiling is hard.
- Cloudflare: free tier, Workers only, no paid features.
- One generation consumed well under one minute of Worker time; the free plan allows 100k requests a day, which is not the constraint. Stitch credits are.
