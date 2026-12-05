import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { NodeNetWebSocket } from "../../src/platform/websocketPolyfill.ts";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function encodeServerFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let headerLen = 2;
  if (len >= 126 && len <= 0xffff) headerLen = 4;
  else if (len > 0xffff) headerLen = 10;
  const out = Buffer.alloc(headerLen + len);
  out[0] = 0x80 | opcode;
  if (len < 126) {
    out[1] = len;
  } else if (len <= 0xffff) {
    out[1] = 126;
    out.writeUInt16BE(len, 2);
  } else {
    out[1] = 127;
    out.writeUInt32BE(Math.floor(len / 0x100000000), 2);
    out.writeUInt32BE(len >>> 0, 6);
  }
  payload.copy(out, headerLen);
  return out;
}

async function startEchoWsServer() {
  const server = createServer((socket) => {
    let upgraded = false;
    let buf: Buffer<ArrayBufferLike> = Buffer.alloc(0);

    socket.on("data", (chunk) => {
      buf = buf.length === 0 ? Buffer.from(chunk) : Buffer.concat([buf, Buffer.from(chunk)]);
      if (!upgraded) {
        const end = buf.indexOf("\r\n\r\n");
        if (end === -1) return;
        const headers = buf.subarray(0, end).toString("latin1");
        buf = buf.subarray(end + 4);
        const match = /Sec-WebSocket-Key:\s*([^\r\n]+)/i.exec(headers);
        const accept = createHash("sha1")
          .update((match?.[1]?.trim() ?? "") + WS_GUID)
          .digest("base64");
        socket.write(
          [
            "HTTP/1.1 101 Switching Protocols",
            "Upgrade: websocket",
            "Connection: Upgrade",
            `Sec-WebSocket-Accept: ${accept}`,
            "",
            "",
          ].join("\r\n"),
        );
        upgraded = true;
      }

      while (buf.length >= 2) {
        const opcode = buf[0]! & 0x0f;
        const masked = (buf[1]! & 0x80) !== 0;
        let len = buf[1]! & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < off + 2) return;
          len = buf.readUInt16BE(off);
          off += 2;
        } else if (len === 127) {
          if (buf.length < off + 8) return;
          len = buf.readUInt32BE(off) * 0x100000000 + buf.readUInt32BE(off + 4);
          off += 8;
        }
        const mask = masked ? buf.subarray(off, off + 4) : null;
        if (masked) {
          if (buf.length < off + 4) return;
          off += 4;
        }
        if (buf.length < off + len) return;
        const payload = Buffer.from(buf.subarray(off, off + len));
        buf = buf.subarray(off + len);
        if (mask) {
          for (let i = 0; i < payload.length; i += 1) {
            payload[i] = payload[i]! ^ mask[i & 3]!;
          }
        }
        if (opcode === 0x1 || opcode === 0x2) {
          socket.write(encodeServerFrame(opcode, payload));
        } else if (opcode === 0x8) {
          socket.write(encodeServerFrame(0x8, payload.subarray(0, 2)));
          socket.end();
          return;
        }
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Failed to bind test WS server");
  return {
    url: `ws://127.0.0.1:${address.port}/rpc`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("NodeNetWebSocket RFC 6455 polyfill for Porffor", () => {
  test("exchanges text, binary ArrayBuffer, and >64KB frames over loopback TCP", async () => {
    const srv = await startEchoWsServer();
    try {
      const ws = new NodeNetWebSocket(srv.url);
      await new Promise<void>((resolve, reject) => {
        ws.addEventListener("open", () => resolve(), { once: true });
        ws.addEventListener("error", (ev) => reject(ev.error ?? new Error("ws error")), { once: true });
      });

      expect(ws.readyState).toBe(NodeNetWebSocket.OPEN);

      // 1. Small UTF-8 text frame
      const textReply = await new Promise<string>((resolve) => {
        ws.addEventListener("message", (ev) => resolve(String(ev.data)), { once: true });
        ws.send("xin chào t3.tui 🚀");
      });
      expect(textReply).toBe("xin chào t3.tui 🚀");

      // 2. Binary ArrayBuffer frame
      const binPayload = new Uint8Array([1, 2, 3, 4, 250, 255]);
      const binReply = await new Promise<ArrayBuffer>((resolve) => {
        ws.addEventListener("message", (ev) => resolve(ev.data as ArrayBuffer), { once: true });
        ws.send(binPayload);
      });
      expect(Array.from(new Uint8Array(binReply))).toEqual([1, 2, 3, 4, 250, 255]);

      // 3. Large >64KB text frame (127 extended length path)
      const largeText = "A".repeat(70_000);
      const largeReply = await new Promise<string>((resolve) => {
        ws.addEventListener("message", (ev) => resolve(String(ev.data)), { once: true });
        ws.send(largeText);
      });
      expect(largeReply.length).toBe(70_000);

      // 4. Clean close
      const closed = await new Promise<{ code: number; wasClean: boolean }>((resolve) => {
        ws.addEventListener("close", (ev) => resolve({ code: ev.code, wasClean: ev.wasClean }), { once: true });
        ws.close(1000, "done");
      });
      expect(closed.code).toBe(1000);
      expect(closed.wasClean).toBe(true);
    } finally {
      await srv.close();
    }
  });
});
