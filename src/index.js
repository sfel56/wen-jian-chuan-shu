import { DurableObject } from "cloudflare:workers";

const ROOM_PATTERN = /^[A-Z2-9]{6,16}$/;
const MAX_SIGNAL_BYTES = 96 * 1024;

function jsonResponse(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    }
  });
}

function normalizeRoom(value) {
  return String(value || "").trim().toUpperCase().replace(/[^A-Z2-9]/g, "");
}

async function iceServers(request, env) {
  const fallback = [
    { urls: ["stun:stun.cloudflare.com:3478"] },
    { urls: ["stun:stun.l.google.com:19302"] }
  ];

  const turnKeyId = String(env.TURN_KEY_ID || "").trim();
  const turnKeyApiToken = String(env.TURN_KEY_API_TOKEN || "").trim();
  if (!turnKeyId || !turnKeyApiToken) {
    return jsonResponse({ iceServers: fallback, turnConfigured: false });
  }

  // TURN credentials are short-lived, but they still spend the account owner's
  // relay quota. Only issue them to pages served from this same origin.
  const origin = request.headers.get("origin");
  const url = new URL(request.url);
  if (origin && new URL(origin).host !== url.host) {
    return jsonResponse({ error: "origin_not_allowed" }, 403);
  }

  try {
    const response = await fetch(
      "https://rtc.live.cloudflare.com/v1/turn/keys/" +
        encodeURIComponent(turnKeyId) +
        "/credentials/generate-ice-servers",
      {
        method: "POST",
        headers: {
          authorization: "Bearer " + turnKeyApiToken,
          "content-type": "application/json"
        },
        body: JSON.stringify({ ttl: 3600 })
      }
    );

    if (!response.ok) {
      return jsonResponse({ iceServers: fallback, turnConfigured: true, turnError: true, turnErrorStatus: response.status });
    }

    const data = await response.json();
    const servers = Array.isArray(data.iceServers) ? data.iceServers : fallback;
    return jsonResponse({ iceServers: servers, turnConfigured: true });
  } catch (error) {
    return jsonResponse({ iceServers: fallback, turnConfigured: true, turnError: true });
  }
}

export class Room extends DurableObject {
  async fetch(request) {
    if (request.headers.get("upgrade") !== "websocket") {
      return jsonResponse({ error: "websocket_required" }, 426);
    }

    const existing = this.ctx.getWebSockets();
    if (existing.length >= 2) {
      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      server.accept();
      server.send(JSON.stringify({ type: "error", code: "room_full", message: "这个房间已经有两台设备了" }));
      server.close(1008, "room full");
      return new Response(null, { status: 101, webSocket: client });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    const role = existing.length === 0 ? "host" : "guest";
    const id = crypto.randomUUID();

    server.serializeAttachment({ id, role });
    this.ctx.acceptWebSocket(server);

    server.send(JSON.stringify({ type: "role", role, peerCount: existing.length + 1 }));

    if (existing.length === 1) {
      for (const peer of existing) {
        try {
          peer.send(JSON.stringify({ type: "peer-joined" }));
        } catch (error) {
          // The close handler will clean up a dead peer.
        }
      }
      server.send(JSON.stringify({ type: "peer-joined" }));
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    if (typeof message !== "string" || message.length > MAX_SIGNAL_BYTES) {
      ws.send(JSON.stringify({ type: "error", code: "bad_message", message: "信令消息过大或格式不对" }));
      return;
    }

    let data;
    try {
      data = JSON.parse(message);
    } catch (error) {
      return;
    }

    if (!data || data.type !== "signal" || !data.data) return;

    for (const peer of this.ctx.getWebSockets()) {
      if (peer !== ws) {
        try {
          peer.send(JSON.stringify({ type: "signal", data: data.data }));
        } catch (error) {
          // Ignore a peer that disappeared between listing and sending.
        }
      }
    }
  }

  async webSocketClose(ws) {
    for (const peer of this.ctx.getWebSockets()) {
      if (peer !== ws) {
        try {
          const attachment = peer.deserializeAttachment() || {};
          attachment.role = "host";
          peer.serializeAttachment(attachment);
          peer.send(JSON.stringify({ type: "peer-left" }));
          peer.send(JSON.stringify({ type: "role", role: "host", promoted: true }));
        } catch (error) {
          // Nothing else to do during close.
        }
      }
    }
  }

  async webSocketError(ws) {
    await this.webSocketClose(ws);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      return jsonResponse({ ok: true, service: "wen-jian-chuan-shu", version: "1.0.0" });
    }

    if (url.pathname === "/api/ice") {
      if (request.method !== "GET") return jsonResponse({ error: "method_not_allowed" }, 405);
      return iceServers(request, env);
    }

    if (url.pathname === "/api/ws") {
      const room = normalizeRoom(url.searchParams.get("room"));
      if (!ROOM_PATTERN.test(room)) {
        return jsonResponse({ error: "bad_room", message: "房间码格式不对" }, 400);
      }
      const stub = env.ROOMS.getByName(room);
      return stub.fetch(request);
    }

    if (url.pathname.indexOf("/api/") === 0) {
      return jsonResponse({ error: "not_found" }, 404);
    }

    return env.ASSETS.fetch(request);
  }
};
