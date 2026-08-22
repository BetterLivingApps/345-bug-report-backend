import crypto from "node:crypto";
import http from "node:http";

const port = Number.parseInt(process.env.PORT || "3000", 10);
const githubRepository = process.env.GITHUB_REPOSITORY || "BetterLivingApps/345";
const githubBranch = process.env.GITHUB_BRANCH || "main";
const corsOrigin = process.env.CORS_ORIGIN || "*";
const maxRequestBytes = 12 * 1024 * 1024;
const maxScreenshotBytes = 8 * 1024 * 1024;
const rateLimitWindowMs = 15 * 60 * 1000;
const rateLimitMaximum = 20;
const rateLimits = new Map();

const server = http.createServer(async (request, response) => {
  setHeaders(response);

  if (request.method === "OPTIONS") {
    response.writeHead(204);
    return response.end();
  }

  if (request.method === "GET" && request.url === "/health") {
    return sendJson(response, 200, { status: "ok" });
  }

  if (request.method !== "POST" || request.url !== "/api/bug-report") {
    return sendJson(response, 404, { error: "not found" });
  }

  if (!allowRequest(clientAddress(request))) {
    return sendJson(response, 429, { error: "too many requests" });
  }

  const token = process.env.GITHUB_BUG_REPORT_TOKEN;
  if (!token) {
    return sendJson(response, 503, { error: "Bug reporting is not configured" });
  }

  try {
    const body = await readJson(request);
    const description = typeof body.description === "string" ? body.description.trim() : "";
    if (!description) {
      return sendJson(response, 400, { error: "description is required" });
    }
    if (description.length > 10_000) {
      return sendJson(response, 400, { error: "description must be at most 10,000 characters" });
    }

    let screenshotUrl;
    if (body.screenshotBase64) {
      const screenshot = decodeJpeg(body.screenshotBase64);
      if (screenshot.length > maxScreenshotBytes) {
        return sendJson(response, 413, { error: "screenshot must be 8 MB or smaller" });
      }
      screenshotUrl = await uploadScreenshot(screenshot, token);
    }

    const issue = await createIssue({ ...body, description, screenshotUrl }, token);
    return sendJson(response, 201, {
      issueNumber: issue.number,
      issueUrl: issue.html_url,
      ...(screenshotUrl ? { screenshotUrl } : {})
    });
  } catch (error) {
    const status = Number.isInteger(error.status) ? error.status : 500;
    console.error("Bug report failed:", error.message);
    if (status >= 400 && status < 500) {
      return sendJson(response, status, {
        error: status === 401 || status === 403 ? "GitHub authorization failed" : error.publicMessage || error.message
      });
    }
    return sendJson(response, 502, { error: "Unable to create bug report" });
  }
});

function setHeaders(response) {
  response.setHeader("Access-Control-Allow-Origin", corsOrigin);
  response.setHeader("Access-Control-Allow-Headers", "Content-Type");
  response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  response.setHeader("Content-Security-Policy", "default-src 'none'");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");
}

function sendJson(response, status, value) {
  const payload = JSON.stringify(value);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload)
  });
  response.end(payload);
}

function clientAddress(request) {
  const forwarded = request.headers["x-forwarded-for"];
  return (typeof forwarded === "string" ? forwarded.split(",")[0].trim() : request.socket.remoteAddress) || "unknown";
}

function allowRequest(address) {
  const now = Date.now();
  const current = rateLimits.get(address);
  if (!current || current.resetAt <= now) {
    rateLimits.set(address, { count: 1, resetAt: now + rateLimitWindowMs });
    return true;
  }
  current.count += 1;
  return current.count <= rateLimitMaximum;
}

async function readJson(request) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > maxRequestBytes) {
      throw publicError(413, "request body is too large");
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw publicError(400, "invalid JSON");
  }
}

function decodeJpeg(value) {
  if (typeof value !== "string") {
    throw publicError(400, "screenshotBase64 must be a string");
  }
  const base64 = value.replace(/^data:image\/jpeg;base64,/i, "").replace(/\s/g, "");
  if (!base64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw publicError(400, "screenshotBase64 is not valid base64");
  }
  const buffer = Buffer.from(base64, "base64");
  if (buffer.length < 3 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
    throw publicError(400, "screenshotBase64 must contain a JPEG image");
  }
  return buffer;
}

async function uploadScreenshot(buffer, token) {
  const id = crypto.randomUUID();
  const path = `bug-reports/screenshots/${id}.jpg`;
  const endpoint = `https://api.github.com/repos/${githubRepository}/contents/${path}`;
  const result = await githubRequest(endpoint, token, {
    method: "PUT",
    body: JSON.stringify({
      message: `[skip ci] Add rage-shake screenshot ${id}`,
      content: buffer.toString("base64"),
      branch: githubBranch
    })
  });
  return result.content?.download_url || result.content?.html_url;
}

async function createIssue(report, token) {
  const endpoint = `https://api.github.com/repos/${githubRepository}/issues`;
  const titleText = report.description.replace(/\s+/g, " ").slice(0, 50) || "Bug report";
  return githubRequest(endpoint, token, {
    method: "POST",
    body: JSON.stringify({
      title: `[Rage Shake] ${titleText}`,
      body: issueBody(report)
    })
  });
}

function issueBody(report) {
  const submittedAt = safeText(report.timestamp) || new Date().toISOString();
  const screenshot = report.screenshotUrl
    ? `\n## Screenshot\n\n![Rage shake screenshot](${report.screenshotUrl})\n`
    : "";
  return `## Description\n\n${report.description}${screenshot}\n## Device information\n\n` +
    `| Field | Value |\n| --- | --- |\n` +
    `| App version | ${tableText(report.appVersion)} |\n` +
    `| Build | ${tableText(report.build)} |\n` +
    `| iOS | ${tableText(report.iOSVersion)} |\n` +
    `| Device | ${tableText(report.device)} |\n` +
    `| Tab | ${tableText(report.tab)} |\n` +
    `| Timestamp | ${tableText(submittedAt)} |\n\n` +
    `_Submitted from the 345 rage-shake reporter._`;
}

function safeText(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function tableText(value) {
  return (safeText(value) || "Not provided").replaceAll("|", "\\|").replaceAll("\n", " ");
}

async function githubRequest(url, token, options) {
  const response = await fetch(url, {
    ...options,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "345-bug-report-backend",
      "X-GitHub-Api-Version": "2022-11-28"
    }
  });
  if (!response.ok) {
    const details = await response.text();
    const error = new Error(`GitHub API ${response.status}: ${details.slice(0, 300)}`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

function publicError(status, message) {
  const error = new Error(message);
  error.status = status;
  error.publicMessage = message;
  return error;
}

server.listen(port, () => {
  console.log(`345 bug-report backend listening on port ${port}`);
});
