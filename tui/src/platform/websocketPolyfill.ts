import { createHash, randomBytes } from "node:crypto";
import { createConnection, type Socket as NetSocket } from "node:net";
import { connect as connectTls, type TLSSocket } from "node:tls";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

type ListenerEntry = {
  readonly listener: (event: any) => void;
  readonly once: boolean;
};

/**
 * Minimal standards-compatible RFC 6455 WHATWG WebSocket client built purely on
 * `node:net`, `node:tls`, and `node:crypto`.
 *
 * Used automatically when running in runtimes without a built-in global `WebSocket`
 * (such as Porffor native binaries), while remaining a no-op on Node >=24 / Bun.
 */
export class NodeNetWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;

  readonly url: string;
  protocol = "";
  extensions = "";
  bufferedAmount = 0;
  binaryType: "blob" | "arraybuffer" = "arraybuffer";
  readyState = NodeNetWebSocket.CONNECTING;

  onopen: ((event: any) => void) | null = null;
  onmessage: ((event: any) => void) | null = null;
  onerror: ((event: any) => void) | null = null;
  onclose: ((event: any) => void) | null = null;

  private readonly listeners = new Map<string, ListenerEntry[]>();
  private socket: NetSocket | TLSSocket | null = null;
  private handshakeDone = false;
  private expectedAccept = "";
  private buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  private fragOpcode = 0;
  private fragChunks: Buffer<ArrayBufferLike>[] = [];
  private closeEmitted = false;

  constructor(url: string | URL, protocols?: string | string[]) {
    const parsed = typeof url === "string" ? new URL(url) : url;
    if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
      throw new SyntaxError(`Unsupported WebSocket protocol: ${parsed.protocol}`);
    }
    this.url = parsed.toString();

    const protocolList =
      typeof protocols === "string"
        ? [protocols]
        : Array.isArray(protocols)
          ? protocols
          : [];

    const isSecure = parsed.protocol === "wss:";
    const host = parsed.hostname;
    const port = parsed.port ? Number(parsed.port) : isSecure ? 443 : 80;
    const path = `${parsed.pathname || "/"}${parsed.search || ""}`;
    const hostHeader = parsed.port ? `${host}:${port}` : host;

    const key = randomBytes(16).toString("base64");
    this.expectedAccept = createHash("sha1").update(key + WS_GUID).digest("base64");

    const sock: NetSocket | TLSSocket = isSecure
      ? connectTls({ host, port, servername: host })
      : createConnection({ host, port });
    this.socket = sock;

    const sendHandshake = () => {
      const headers = [
        `GET ${path} HTTP/1.1`,
        `Host: ${hostHeader}`,
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Key: ${key}`,
        "Sec-WebSocket-Version: 13",
      ];
      if (protocolList.length > 0) {
        headers.push(`Sec-WebSocket-Protocol: ${protocolList.join(", ")}`);
      }
      headers.push("", "");
      sock.write(headers.join("\r\n"));
    };

    sock.on(isSecure ? "secureConnect" : "connect", sendHandshake);
    sock.on("data", (chunk: Buffer | Uint8Array | string) => {
      const bytes = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
      this.buffer = this.buffer.length === 0 ? bytes : Buffer.concat([this.buffer, bytes]);
      this.processIncoming();
    });
    sock.on("error", (err: Error) => {
      this.emitEvent("error", { type: "error", error: err, message: err.message });
      this.finishClose(1006, err.message, false);
    });
    sock.on("close", () => {
      this.finishClose(1006, "", false);
    });
  }

  addEventListener(
    type: string,
    listener: ((event: any) => void) | { handleEvent(event: any): void } | null,
    options?: boolean | { once?: boolean },
  ): void {
    if (!listener) return;
    const fn = typeof listener === "function" ? listener : (ev: any) => listener.handleEvent(ev);
    const once = typeof options === "object" && options !== null && options.once === true;
    const list = this.listeners.get(type) ?? [];
    list.push({ listener: fn, once });
    this.listeners.set(type, list);
  }

  removeEventListener(
    type: string,
    listener: ((event: any) => void) | { handleEvent(event: any): void } | null,
  ): void {
    if (!listener) return;
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((entry) => entry.listener !== listener),
    );
  }

  dispatchEvent(event: { type: string }): boolean {
    this.emitEvent(event.type, event);
    return true;
  }

  send(data: string | ArrayBuffer | ArrayBufferView): void {
    if (this.readyState === NodeNetWebSocket.CONNECTING) {
      throw new Error("WebSocket is still in CONNECTING state");
    }
    if (this.readyState !== NodeNetWebSocket.OPEN || !this.socket) {
      return;
    }
    if (typeof data === "string") {
      this.writeFrame(0x1, Buffer.from(data, "utf8"));
      return;
    }
    if (data instanceof ArrayBuffer) {
      this.writeFrame(0x2, Buffer.from(new Uint8Array(data)));
      return;
    }
    if (ArrayBuffer.isView(data)) {
      this.writeFrame(0x2, Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    }
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState === NodeNetWebSocket.CLOSING || this.readyState === NodeNetWebSocket.CLOSED) {
      return;
    }
    if (this.readyState === NodeNetWebSocket.CONNECTING) {
      this.readyState = NodeNetWebSocket.CLOSING;
      this.socket?.destroy();
      this.finishClose(code, reason, false);
      return;
    }
    this.readyState = NodeNetWebSocket.CLOSING;
    const reasonBuf = Buffer.from(reason, "utf8");
    const payload = Buffer.alloc(2 + reasonBuf.length);
    payload.writeUInt16BE(code, 0);
    reasonBuf.copy(payload, 2);
    this.writeFrame(0x8, payload);
    this.socket?.end();
    this.finishClose(code, reason, true);
  }

  private writeFrame(opcode: number, payload: Buffer): void {
    if (!this.socket || this.socket.destroyed) return;
    const len = payload.length;
    const mask = randomBytes(4);
    let headerLen = 2;
    if (len >= 126 && len <= 0xffff) headerLen = 4;
    else if (len > 0xffff) headerLen = 10;

    const frame = Buffer.alloc(headerLen + 4 + len);
    frame[0] = 0x80 | (opcode & 0x0f);
    if (len < 126) {
      frame[1] = 0x80 | len;
    } else if (len <= 0xffff) {
      frame[1] = 0x80 | 126;
      frame.writeUInt16BE(len, 2);
    } else {
      frame[1] = 0x80 | 127;
      frame.writeUInt32BE(Math.floor(len / 0x100000000), 2);
      frame.writeUInt32BE(len >>> 0, 6);
    }
    mask.copy(frame, headerLen);
    const dataOffset = headerLen + 4;
    for (let i = 0; i < len; i += 1) {
      frame[dataOffset + i] = payload[i]! ^ mask[i & 3]!;
    }
    this.socket.write(frame);
  }

  private processIncoming(): void {
    if (!this.handshakeDone) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) return;
      const rawHeaders = this.buffer.subarray(0, headerEnd).toString("latin1");
      this.buffer = this.buffer.subarray(headerEnd + 4);

      const lines = rawHeaders.split("\r\n");
      const statusLine = lines[0] ?? "";
      if (!/^HTTP\/1\.[01]\s+101\b/.test(statusLine)) {
        const err = new Error(`WebSocket handshake failed: ${statusLine}`);
        this.emitEvent("error", { type: "error", error: err, message: err.message });
        this.socket?.destroy();
        this.finishClose(1006, err.message, false);
        return;
      }

      const headerMap = new Map<string, string>();
      for (let i = 1; i < lines.length; i += 1) {
        const line = lines[i] ?? "";
        const sep = line.indexOf(":");
        if (sep === -1) continue;
        headerMap.set(line.slice(0, sep).trim().toLowerCase(), line.slice(sep + 1).trim());
      }

      const accept = headerMap.get("sec-websocket-accept");
      if (accept !== this.expectedAccept) {
        const err = new Error("WebSocket handshake failed: invalid Sec-WebSocket-Accept");
        this.emitEvent("error", { type: "error", error: err, message: err.message });
        this.socket?.destroy();
        this.finishClose(1006, err.message, false);
        return;
      }

      this.protocol = headerMap.get("sec-websocket-protocol") ?? "";
      this.extensions = headerMap.get("sec-websocket-extensions") ?? "";
      this.handshakeDone = true;
      this.readyState = NodeNetWebSocket.OPEN;
      this.emitEvent("open", { type: "open" });
    }

    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0]!;
      const b1 = this.buffer[1]!;
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < offset + 2) return;
        payloadLen = this.buffer.readUInt16BE(offset);
        offset += 2;
      } else if (payloadLen === 127) {
        if (this.buffer.length < offset + 8) return;
        const hi = this.buffer.readUInt32BE(offset);
        const lo = this.buffer.readUInt32BE(offset + 4);
        payloadLen = hi * 0x100000000 + lo;
        offset += 8;
      }

      let maskKey: Buffer | null = null;
      if (masked) {
        if (this.buffer.length < offset + 4) return;
        maskKey = this.buffer.subarray(offset, offset + 4);
        offset += 4;
      }

      if (this.buffer.length < offset + payloadLen) return;
      const payload = Buffer.from(this.buffer.subarray(offset, offset + payloadLen));
      this.buffer = this.buffer.subarray(offset + payloadLen);

      if (maskKey) {
        for (let i = 0; i < payload.length; i += 1) {
          payload[i] = payload[i]! ^ maskKey[i & 3]!;
        }
      }

      this.handleFrame(fin, opcode, payload);
    }
  }

  private handleFrame(fin: boolean, opcode: number, payload: Buffer): void {
    if (opcode === 0x9) {
      // Ping -> Pong
      this.writeFrame(0xa, payload);
      return;
    }
    if (opcode === 0xa) {
      // Pong -> ignore
      return;
    }
    if (opcode === 0x8) {
      // Close frame
      const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
      const reason = payload.length > 2 ? payload.subarray(2).toString("utf8") : "";
      if (this.readyState === NodeNetWebSocket.OPEN) {
        this.writeFrame(0x8, payload.subarray(0, Math.min(payload.length, 2)));
      }
      this.socket?.end();
      this.finishClose(code, reason, true);
      return;
    }

    if (opcode === 0x1 || opcode === 0x2) {
      if (fin) {
        this.deliverMessage(opcode, payload);
      } else {
        this.fragOpcode = opcode;
        this.fragChunks = [payload];
      }
      return;
    }

    if (opcode === 0x0 && this.fragOpcode !== 0) {
      this.fragChunks.push(payload);
      if (fin) {
        const combined = Buffer.concat(this.fragChunks);
        const op = this.fragOpcode;
        this.fragOpcode = 0;
        this.fragChunks = [];
        this.deliverMessage(op, combined);
      }
    }
  }

  private deliverMessage(opcode: number, payload: Buffer): void {
    if (opcode === 0x1) {
      this.emitEvent("message", { type: "message", data: payload.toString("utf8") });
      return;
    }
    const ab = payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength);
    this.emitEvent("message", { type: "message", data: ab });
  }

  private finishClose(code: number, reason: string, wasClean: boolean): void {
    if (this.closeEmitted) return;
    this.closeEmitted = true;
    this.readyState = NodeNetWebSocket.CLOSED;
    this.emitEvent("close", { type: "close", code, reason, wasClean });
  }

  private emitEvent(type: string, event: any): void {
    const handler =
      type === "open"
        ? this.onopen
        : type === "message"
          ? this.onmessage
          : type === "error"
            ? this.onerror
            : type === "close"
              ? this.onclose
              : null;
    if (handler) {
      try {
        handler.call(this, event);
      } catch {
        // Keep socket loop alive on handler error
      }
    }
    const list = this.listeners.get(type);
    if (!list || list.length === 0) return;
    const snapshot = [...list];
    for (const entry of snapshot) {
      if (entry.once) {
        this.removeEventListener(type, entry.listener);
      }
      try {
        entry.listener.call(this, event);
      } catch {
        // Keep socket loop alive
      }
    }
  }
}

/**
 * Installs `NodeNetWebSocket` onto `globalThis.WebSocket` only when the current runtime
 * does not provide a native `WebSocket` implementation (e.g. Porffor native binaries).
 */
export function installWebSocketPolyfillIfNeeded(): boolean {
  if (typeof globalThis.WebSocket !== "undefined") {
    return false;
  }
  (globalThis as unknown as { WebSocket: typeof NodeNetWebSocket }).WebSocket = NodeNetWebSocket;
  return true;
}
