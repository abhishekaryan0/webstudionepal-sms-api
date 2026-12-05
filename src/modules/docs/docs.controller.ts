import { Request, Response } from "express";

export const openApiSpec = {
  openapi: "3.1.0",
  info: {
    title: "WebstudioSMS SMS API",
    version: "2.0.0",
    description: "Wholesale SMS Gateway API for sending messages, checking delivery status, and monitoring account balance.",
  },
  servers: [
    {
      url: "https://sms.webstudiosms.com/api/v1",
      description: "Production Gateway",
    },
  ],
  paths: {
    "/sms/send": {
      post: {
        summary: "Send SMS",
        description: "Submit an SMS message for immediate delivery.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["to", "message"],
                properties: {
                  to: { type: "string", example: "+9779841234567", description: "Recipient phone number in E.164 format" },
                  message: { type: "string", example: "Your verification code is 849201", description: "Message content (plain text or unicode)" },
                  sender: { type: "string", example: "WEBSTUDIOSMS", description: "Approved Sender ID (optional)" },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Message accepted for delivery",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    success: { type: "boolean", example: true },
                    message_id: { type: "string", example: "WS-MSG-MWLYKL8N-B6E7F08C" },
                    status: { type: "string", example: "accepted" },
                    sms_count: { type: "integer", example: 1 },
                    recipient: { type: "string", example: "9779841234567" },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/sms/{messageId}": {
      get: {
        summary: "Check Status",
        description: "Check delivery status of a submitted message.",
        parameters: [
          { name: "messageId", in: "path", required: true, schema: { type: "string" }, example: "WS-MSG-MWLYKL8N-B6E7F08C" },
        ],
        responses: {
          "200": {
            description: "Message status",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    success: { type: "boolean", example: true },
                    data: {
                      type: "object",
                      properties: {
                        message_id: { type: "string", example: "WS-MSG-MWLYKL8N-B6E7F08C" },
                        recipient: { type: "string", example: "9779841234567" },
                        sender: { type: "string", example: "WEBSTUDIOSMS" },
                        status: { type: "string", example: "delivered" },
                        dlr_status: { type: "string", example: "DELIVRD" },
                        delivered_at: { type: "string", example: "2026-11-18T10:08:23.038Z" },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/account/balance": {
      get: {
        summary: "Check Balance",
        description: "Check current available account balance.",
        responses: {
          "200": {
            description: "Available balance",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    success: { type: "boolean", example: true },
                    data: {
                      type: "object",
                      properties: {
                        customer_code: { type: "string", example: "CUST-ARYAN-01" },
                        currency: { type: "string", example: "USD" },
                        balance: { type: "number", example: 1250.5 },
                        credit_limit: { type: "number", example: 500.0 },
                        available_credit: { type: "number", example: 1750.5 },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
};

export const docsController = {
  getOpenApiJson(_req: Request, res: Response) {
    res.setHeader("Content-Type", "application/json");
    res.status(200).send(JSON.stringify(openApiSpec, null, 2));
  },

  getSwaggerHtml(_req: Request, res: Response) {
    res.removeHeader("X-Frame-Options");
    res.setHeader("Content-Security-Policy", "frame-ancestors *");

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>WebstudioSMS – SMS API Documentation</title>
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='%230284c7'><path d='M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5'/></svg>" />
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet">
  <style>
    :root {
      --bg: #090d16;
      --card: #0f172a;
      --code-bg: #030712;
      --border: #1e293b;
      --border-focus: #38bdf8;
      --text: #f8fafc;
      --muted: #94a3b8;
      --accent: #38bdf8;
      --green: #10b981;
      --blue: #3b82f6;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background: var(--bg);
      color: var(--text);
      font-family: 'Inter', -apple-system, sans-serif;
      font-size: 14px;
      line-height: 1.6;
      -webkit-font-smoothing: antialiased;
    }

    /* Top Header */
    .topbar {
      position: sticky;
      top: 0;
      z-index: 50;
      height: 60px;
      background: rgba(15, 23, 42, 0.95);
      backdrop-filter: blur(12px);
      border-bottom: 1px solid var(--border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0 28px;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
      font-weight: 700;
      font-size: 16px;
      color: #fff;
      text-decoration: none;
    }
    .host-tag {
      font-family: 'JetBrains Mono', monospace;
      font-size: 12px;
      background: rgba(3, 7, 18, 0.8);
      border: 1px solid var(--border);
      color: var(--accent);
      padding: 5px 12px;
      border-radius: 6px;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .host-tag button {
      background: none;
      border: none;
      color: var(--muted);
      cursor: pointer;
      display: flex;
      align-items: center;
    }
    .host-tag button:hover { color: #fff; }

    /* Layout */
    .wrapper {
      max-width: 1180px;
      margin: 0 auto;
      padding: 36px 24px 80px;
      display: grid;
      grid-template-columns: 240px 1fr;
      gap: 36px;
    }

    /* Sticky Sidebar Navigation */
    .nav {
      position: sticky;
      top: 96px;
      height: fit-content;
    }
    .nav-title {
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--muted);
      margin-bottom: 10px;
    }
    .nav-link {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 12px;
      border-radius: 6px;
      color: var(--muted);
      text-decoration: none;
      font-size: 13px;
      font-weight: 500;
      margin-bottom: 4px;
      transition: all 0.15s;
    }
    .nav-link:hover, .nav-link.active {
      background: var(--card);
      color: #fff;
    }
    .badge {
      font-family: 'JetBrains Mono', monospace;
      font-size: 10px;
      font-weight: 700;
      padding: 2px 5px;
      border-radius: 4px;
    }
    .badge-post { background: rgba(16, 185, 129, 0.15); color: var(--green); }
    .badge-get { background: rgba(59, 130, 246, 0.15); color: var(--blue); }

    /* Content Cards */
    .section-card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 28px;
      margin-bottom: 28px;
      scroll-margin-top: 84px;
    }
    h2 { font-size: 20px; font-weight: 700; margin-bottom: 8px; color: #fff; }
    .section-subtitle { color: var(--muted); margin-bottom: 20px; font-size: 13px; }

    .endpoint-pill {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      background: #090d16;
      border: 1px solid var(--border);
      padding: 6px 14px;
      border-radius: 6px;
      margin-bottom: 16px;
      font-family: 'JetBrains Mono', monospace;
      font-size: 13px;
    }

    /* Parameter Grid */
    .params-title {
      font-size: 12px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--muted);
      margin: 18px 0 10px;
    }
    .param-row {
      display: flex;
      align-items: baseline;
      padding: 8px 0;
      border-bottom: 1px solid rgba(255, 255, 255, 0.05);
      font-size: 13px;
    }
    .param-name {
      font-family: 'JetBrains Mono', monospace;
      font-weight: 600;
      color: var(--accent);
      width: 110px;
      flex-shrink: 0;
    }
    .param-tag {
      font-size: 10px;
      padding: 1px 5px;
      border-radius: 3px;
      margin-right: 12px;
      font-weight: 600;
    }
    .tag-req { background: rgba(244, 63, 94, 0.15); color: #f43f5e; }
    .tag-opt { background: rgba(148, 163, 184, 0.15); color: var(--muted); }
    .param-desc { color: #cbd5e1; font-size: 13px; }

    /* Code Box & Tabs */
    .code-box {
      background: var(--code-bg);
      border: 1px solid var(--border);
      border-radius: 8px;
      overflow: hidden;
      margin-top: 16px;
    }
    .code-top {
      background: #0d1527;
      padding: 8px 14px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      border-bottom: 1px solid var(--border);
    }
    .tabs { display: flex; gap: 4px; }
    .tab-btn {
      background: transparent;
      border: none;
      color: var(--muted);
      font-size: 12px;
      font-weight: 600;
      padding: 4px 10px;
      border-radius: 4px;
      cursor: pointer;
      transition: all 0.15s;
    }
    .tab-btn:hover { color: #fff; }
    .tab-btn.active {
      background: rgba(56, 189, 248, 0.15);
      color: var(--accent);
    }
    .copy-btn {
      background: transparent;
      border: none;
      color: var(--muted);
      font-size: 12px;
      cursor: pointer;
      padding: 3px 8px;
      border-radius: 4px;
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .copy-btn:hover { color: #fff; background: rgba(255, 255, 255, 0.05); }

    pre {
      padding: 16px;
      font-family: 'JetBrains Mono', monospace;
      font-size: 12px;
      line-height: 1.5;
      color: #e2e8f0;
      overflow-x: auto;
    }

    .response-label {
      font-size: 11px;
      font-weight: 600;
      color: var(--green);
      margin-top: 16px;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }

    @media (max-width: 860px) {
      .wrapper { grid-template-columns: 1fr; }
      .nav { display: none; }
    }
  </style>
</head>
<body>

  <!-- Top Bar -->
  <header class="topbar">
    <a href="/api/v1/docs" class="brand">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
        <path d="M12 2L2 7L12 12L22 7L12 2Z" fill="#38bdf8"/>
        <path d="M2 17L12 22L22 17" stroke="#38bdf8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M2 12L12 17L22 12" stroke="#38bdf8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
      <span>WebstudioSMS</span>
    </a>
    <div class="host-tag">
      <span>Base URL: <strong>https://sms.webstudiosms.com/api/v1</strong></span>
      <button onclick="copyText('https://sms.webstudiosms.com/api/v1', this)" title="Copy Base URL">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
        </svg>
      </button>
    </div>
  </header>

  <div class="wrapper">
    <!-- Sidebar Navigation -->
    <nav class="nav">
      <div class="nav-title">Integration Guide</div>
      <a href="#auth" class="nav-link active">Authentication</a>
      <a href="#send-sms" class="nav-link">
        <span class="badge badge-post">POST</span>
        <span>Send SMS</span>
      </a>
      <a href="#get-status" class="nav-link">
        <span class="badge badge-get">GET</span>
        <span>Check Status</span>
      </a>
      <a href="#get-balance" class="nav-link">
        <span class="badge badge-get">GET</span>
        <span>Check Balance</span>
      </a>
      <a href="#webhooks" class="nav-link">DLR Webhooks</a>
    </nav>

    <!-- Main Content -->
    <main>
      <!-- Authentication -->
      <section id="auth" class="section-card">
        <h2>Authentication</h2>
        <p class="section-subtitle">Pass your API Secret with every request via HTTP header:</p>

        <div class="code-box">
          <div class="code-top">
            <span style="font-size: 11px; color: var(--muted);">Header Format</span>
            <button class="copy-btn" onclick="copySnippet('auth-code', this)">Copy</button>
          </div>
          <pre id="auth-code"><code>Authorization: Bearer ws_sec_YOUR_API_SECRET
# OR
X-API-Key: ws_sec_YOUR_API_SECRET</code></pre>
        </div>
      </section>

      <!-- 1. Send SMS -->
      <section id="send-sms" class="section-card">
        <h2>Send SMS Message</h2>
        <div class="endpoint-pill">
          <span class="badge badge-post">POST</span>
          <span>/api/v1/sms/send</span>
        </div>
        <p class="section-subtitle">Submit an SMS message for immediate termination.</p>

        <div class="params-title">Request Body Parameters</div>
        <div class="param-row">
          <span class="param-name">to</span>
          <span class="param-tag tag-req">required</span>
          <span class="param-desc">Recipient mobile number in international E.164 format (e.g. <code>+9779841234567</code>).</span>
        </div>
        <div class="param-row">
          <span class="param-name">message</span>
          <span class="param-tag tag-req">required</span>
          <span class="param-desc">Message content (supports standard GSM 7-bit and Unicode/Nepali/Bengali).</span>
        </div>
        <div class="param-row">
          <span class="param-name">sender</span>
          <span class="param-tag tag-opt">optional</span>
          <span class="param-desc">Your approved Sender ID (e.g. <code>WEBSTUDIOSMS</code>). Uses account default if omitted.</span>
        </div>

        <!-- Code Snippet -->
        <div class="code-box">
          <div class="code-top">
            <div class="tabs">
              <button class="tab-btn active" onclick="switchLang(this, 'send', 'curl')">cURL</button>
              <button class="tab-btn" onclick="switchLang(this, 'send', 'node')">Node.js</button>
              <button class="tab-btn" onclick="switchLang(this, 'send', 'python')">Python</button>
              <button class="tab-btn" onclick="switchLang(this, 'send', 'php')">PHP</button>
            </div>
            <button class="copy-btn" onclick="copySnippet('code-send', this)">Copy</button>
          </div>
          <pre id="code-send"><code class="snippet-content"></code></pre>
        </div>

        <div class="response-label">&#x2714; Response Example (200 OK)</div>
        <div class="code-box" style="margin-top: 8px;">
          <pre><code>{
  "success": true,
  "message_id": "WS-MSG-MWLYKL8N-B6E7F08C",
  "status": "accepted",
  "sms_count": 1,
  "recipient": "9779841234567"
}</code></pre>
        </div>
      </section>

      <!-- 2. Check Status -->
      <section id="get-status" class="section-card">
        <h2>Check Delivery Status</h2>
        <div class="endpoint-pill">
          <span class="badge badge-get">GET</span>
          <span>/api/v1/sms/{messageId}</span>
        </div>
        <p class="section-subtitle">Retrieve delivery status and timestamps for a message.</p>

        <div class="params-title">Path Parameters</div>
        <div class="param-row">
          <span class="param-name">messageId</span>
          <span class="param-tag tag-req">required</span>
          <span class="param-desc">The message ID returned from <code>POST /sms/send</code>.</span>
        </div>

        <!-- Code Snippet -->
        <div class="code-box">
          <div class="code-top">
            <div class="tabs">
              <button class="tab-btn active" onclick="switchLang(this, 'status', 'curl')">cURL</button>
              <button class="tab-btn" onclick="switchLang(this, 'status', 'node')">Node.js</button>
              <button class="tab-btn" onclick="switchLang(this, 'status', 'python')">Python</button>
              <button class="tab-btn" onclick="switchLang(this, 'status', 'php')">PHP</button>
            </div>
            <button class="copy-btn" onclick="copySnippet('code-status', this)">Copy</button>
          </div>
          <pre id="code-status"><code class="snippet-content"></code></pre>
        </div>

        <div class="response-label">&#x2714; Response Example (200 OK)</div>
        <div class="code-box" style="margin-top: 8px;">
          <pre><code>{
  "success": true,
  "data": {
    "message_id": "WS-MSG-MWLYKL8N-B6E7F08C",
    "recipient": "9779841234567",
    "sender": "WEBSTUDIOSMS",
    "status": "delivered",
    "dlr_status": "DELIVRD",
    "delivered_at": "2026-11-18T10:08:23.038Z"
  }
}</code></pre>
        </div>
      </section>

      <!-- 3. Check Balance -->
      <section id="get-balance" class="section-card">
        <h2>Check Account Balance</h2>
        <div class="endpoint-pill">
          <span class="badge badge-get">GET</span>
          <span>/api/v1/account/balance</span>
        </div>
        <p class="section-subtitle">Returns your current prepaid balance and available credit.</p>

        <!-- Code Snippet -->
        <div class="code-box">
          <div class="code-top">
            <div class="tabs">
              <button class="tab-btn active" onclick="switchLang(this, 'bal', 'curl')">cURL</button>
              <button class="tab-btn" onclick="switchLang(this, 'bal', 'node')">Node.js</button>
              <button class="tab-btn" onclick="switchLang(this, 'bal', 'python')">Python</button>
              <button class="tab-btn" onclick="switchLang(this, 'bal', 'php')">PHP</button>
            </div>
            <button class="copy-btn" onclick="copySnippet('code-bal', this)">Copy</button>
          </div>
          <pre id="code-bal"><code class="snippet-content"></code></pre>
        </div>

        <div class="response-label">&#x2714; Response Example (200 OK)</div>
        <div class="code-box" style="margin-top: 8px;">
          <pre><code>{
  "success": true,
  "data": {
    "customer_code": "CUST-ARYAN-01",
    "currency": "USD",
    "balance": 1250.5,
    "credit_limit": 500.0,
    "available_credit": 1750.5
  }
}</code></pre>
        </div>
      </section>

      <!-- 4. Webhooks -->
      <section id="webhooks" class="section-card">
        <h2>Delivery Receipts (DLR) Webhook</h2>
        <p class="section-subtitle">Real-time delivery status pushed to your webhook URL via HTTP POST:</p>

        <div class="code-box">
          <div class="code-top">
            <span style="font-size: 11px; color: var(--muted);">Webhook Payload</span>
            <button class="copy-btn" onclick="copySnippet('code-dlr', this)">Copy</button>
          </div>
          <pre id="code-dlr"><code>{
  "event": "message.dlr_updated",
  "message_id": "WS-MSG-MWLYKL8N-B6E7F08C",
  "recipient": "9779841234567",
  "sender": "WEBSTUDIOSMS",
  "status": "delivered",
  "dlr_status": "DELIVRD",
  "delivered_at": "2026-11-18T10:08:23.038Z"
}</code></pre>
        </div>
        <p style="margin-top: 12px; font-size: 12px; color: var(--muted);">Your endpoint should acknowledge with an HTTP <code>200 OK</code> status.</p>
      </section>
    </main>
  </div>

  <script>
    const SNIPPETS = {
      send: {
        curl: \`curl -X POST https://sms.webstudiosms.com/api/v1/sms/send \\\\
  -H "Authorization: Bearer ws_sec_YOUR_API_SECRET" \\\\
  -H "Content-Type: application/json" \\\\
  -d '{
    "to": "+9779841234567",
    "sender": "WEBSTUDIOSMS",
    "message": "Your verification code is 849201"
  }'\`,
        node: \`const response = await fetch("https://sms.webstudiosms.com/api/v1/sms/send", {
  method: "POST",
  headers: {
    "Authorization": "Bearer ws_sec_YOUR_API_SECRET",
    "Content-Type": "application/json"
  },
  body: JSON.stringify({
    to: "+9779841234567",
    sender: "WEBSTUDIOSMS",
    message: "Your verification code is 849201"
  })
});
const data = await response.json();
console.log(data);\`,
        python: \`import requests

res = requests.post(
    "https://sms.webstudiosms.com/api/v1/sms/send",
    headers={"Authorization": "Bearer ws_sec_YOUR_API_SECRET"},
    json={
        "to": "+9779841234567",
        "sender": "WEBSTUDIOSMS",
        "message": "Your verification code is 849201"
    }
)
print(res.json())\`,
        php: \`<?php
$ch = curl_init("https://sms.webstudiosms.com/api/v1/sms/send");
curl_setopt_array($ch, [
  CURLOPT_RETURNTRANSFER => true,
  CURLOPT_POST => true,
  CURLOPT_POSTFIELDS => json_encode([
    "to" => "+9779841234567",
    "sender" => "WEBSTUDIOSMS",
    "message" => "Your verification code is 849201"
  ]),
  CURLOPT_HTTPHEADER => [
    "Authorization: Bearer ws_sec_YOUR_API_SECRET",
    "Content-Type: application/json"
  ]
]);
$res = curl_exec($ch);
curl_close($ch);
echo $res;\`
      },
      status: {
        curl: \`curl -X GET https://sms.webstudiosms.com/api/v1/sms/WS-MSG-MWLYKL8N-B6E7F08C \\\\
  -H "Authorization: Bearer ws_sec_YOUR_API_SECRET"\`,
        node: \`const res = await fetch("https://sms.webstudiosms.com/api/v1/sms/WS-MSG-MWLYKL8N-B6E7F08C", {
  headers: { "Authorization": "Bearer ws_sec_YOUR_API_SECRET" }
});
console.log(await res.json());\`,
        python: \`import requests

res = requests.get(
    "https://sms.webstudiosms.com/api/v1/sms/WS-MSG-MWLYKL8N-B6E7F08C",
    headers={"Authorization": "Bearer ws_sec_YOUR_API_SECRET"}
)
print(res.json())\`,
        php: \`<?php
$ch = curl_init("https://sms.webstudiosms.com/api/v1/sms/WS-MSG-MWLYKL8N-B6E7F08C");
curl_setopt_array($ch, [
  CURLOPT_RETURNTRANSFER => true,
  CURLOPT_HTTPHEADER => ["Authorization: Bearer ws_sec_YOUR_API_SECRET"]
]);
$res = curl_exec($ch);
curl_close($ch);
echo $res;\`
      },
      bal: {
        curl: \`curl -X GET https://sms.webstudiosms.com/api/v1/account/balance \\\\
  -H "Authorization: Bearer ws_sec_YOUR_API_SECRET"\`,
        node: \`const res = await fetch("https://sms.webstudiosms.com/api/v1/account/balance", {
  headers: { "Authorization": "Bearer ws_sec_YOUR_API_SECRET" }
});
console.log(await res.json());\`,
        python: \`import requests

res = requests.get(
    "https://sms.webstudiosms.com/api/v1/account/balance",
    headers={"Authorization": "Bearer ws_sec_YOUR_API_SECRET"}
)
print(res.json())\`,
        php: \`<?php
$ch = curl_init("https://sms.webstudiosms.com/api/v1/account/balance");
curl_setopt_array($ch, [
  CURLOPT_RETURNTRANSFER => true,
  CURLOPT_HTTPHEADER => ["Authorization: Bearer ws_sec_YOUR_API_SECRET"]
]);
$res = curl_exec($ch);
curl_close($ch);
echo $res;\`
      }
    };

    function renderSnippets() {
      document.querySelector('#code-send .snippet-content').textContent = SNIPPETS.send.curl;
      document.querySelector('#code-status .snippet-content').textContent = SNIPPETS.status.curl;
      document.querySelector('#code-bal .snippet-content').textContent = SNIPPETS.bal.curl;
    }
    renderSnippets();

    function switchLang(btn, endpoint, lang) {
      const parentTabs = btn.closest('.tabs');
      parentTabs.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');

      const targetBox = btn.closest('.code-box').querySelector('.snippet-content');
      targetBox.textContent = SNIPPETS[endpoint][lang];
    }

    function copySnippet(id, btn) {
      const code = document.getElementById(id).textContent;
      navigator.clipboard.writeText(code);
      const prev = btn.textContent;
      btn.textContent = 'Copied!';
      setTimeout(() => btn.textContent = prev, 1500);
    }

    function copyText(txt, btn) {
      navigator.clipboard.writeText(txt);
      alert('Copied Base URL to clipboard');
    }
  </script>
</body>
</html>`;

    res.setHeader("Content-Type", "text/html");
    res.status(200).send(html);
  },
};
