import type { VercelRequest, VercelResponse } from "@vercel/node";

const POST_ENDPOINTS = new Set([
  "conversations.join",
  "chat.postMessage",
]);

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader("Access-Control-Allow-Credentials", "true");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,OPTIONS,PATCH,DELETE,POST,PUT");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization"
  );

  if (req.method === "OPTIONS") {
    res.status(200).end();
    return;
  }

  const { endpoint, token, params } = req.body || {};

  if (!endpoint || !token) {
    res.status(400).json({ ok: false, error: "Missing endpoint or token" });
    return;
  }

  try {
    const isPost = POST_ENDPOINTS.has(endpoint);
    const url = new URL(`https://slack.com/api/${endpoint}`);

    let fetchOptions: RequestInit;
    if (isPost) {
      fetchOptions = {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json; charset=utf-8",
        },
        body: JSON.stringify(params || {}),
      };
    } else {
      if (params && typeof params === "object") {
        Object.entries(params).forEach(([k, v]) => {
          if (v !== undefined && v !== null && v !== "") {
            url.searchParams.append(k, String(v));
          }
        });
      }
      fetchOptions = {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
        },
      };
    }

    const slackRes = await fetch(url.toString(), fetchOptions);
    const data = await slackRes.json();
    res.status(200).json(data);
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err.message || "Proxy failure" });
  }
}
