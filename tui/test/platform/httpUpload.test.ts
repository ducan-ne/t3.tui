/**
 * The attachment upload's transport (web's XHR in `attachmentUploadQueue.ts` `uploadBytes`): a POST whose body goes
 * chunk by chunk, each chunk the socket takes heard as progress. It must not be `fetch` with a stream body, which
 * the native binary's `fetch` rejects.
 */
import { afterEach, describe, expect, test } from "bun:test";

import { postChunks } from "../../src/platform/httpUpload.ts";

let server: ReturnType<typeof Bun.serve> | null = null;
afterEach(() => {
  server?.stop(true);
  server = null;
});

function serve(status: number) {
  const received: Array<{ readonly contentType: string | null; readonly contentLength: string | null; readonly body: Uint8Array }> = [];
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      received.push({
        contentType: request.headers.get("content-type"),
        contentLength: request.headers.get("content-length"),
        body: new Uint8Array(await request.arrayBuffer()),
      });
      return new Response(null, { status });
    },
  });
  return { url: `http://127.0.0.1:${server.port}/api/attachments/upload/up-1`, received };
}

const chunksOf = (bytes: Uint8Array, size: number) => {
  let at = 0;
  return () => {
    const chunk = bytes.subarray(at, at + size);
    at += chunk.length;
    return chunk;
  };
};

describe("postChunks", () => {
  test("posts the body chunk by chunk with its headers, and hears each chunk the socket takes", async () => {
    const { url, received } = serve(204);
    const bytes = new Uint8Array(700_000).map((_, index) => index % 251);
    const sent: number[] = [];
    const status = await postChunks(url, {
      headers: { "content-type": "image/png", "content-length": String(bytes.length) },
      next: chunksOf(bytes, 262_144),
      onSent: (total) => sent.push(total),
      signal: new AbortController().signal,
    });
    expect(status).toBe(204);
    expect(sent).toEqual([262_144, 524_288, 700_000]);
    expect(received).toHaveLength(1);
    expect(received[0]!.contentType).toBe("image/png");
    expect(received[0]!.contentLength).toBe("700000");
    expect(received[0]!.body).toEqual(bytes);
  });

  test("a rejected upload resolves with the server's status", async () => {
    const { url } = serve(500);
    const bytes = new Uint8Array(10).fill(1);
    const status = await postChunks(url, {
      headers: { "content-type": "text/plain", "content-length": "10" },
      next: chunksOf(bytes, 4),
      onSent: () => undefined,
      signal: new AbortController().signal,
    });
    expect(status).toBe(500);
  });

  test("an abort, a body that cannot be read, or no server rejects the post", async () => {
    const { url } = serve(204);
    const headers = { "content-type": "text/plain", "content-length": "1000" };
    const controller = new AbortController();
    let calls = 0;
    const aborted = postChunks(url, {
      headers,
      // The body stalls after its first chunk, as a stalled upload does; the stall timer's abort ends it.
      next: () => {
        calls += 1;
        if (calls === 1) return new Uint8Array(10);
        controller.abort();
        return new Uint8Array(10);
      },
      onSent: () => undefined,
      signal: controller.signal,
    });
    await expect(aborted).rejects.toThrow();
    const unreadable = postChunks(url, {
      headers,
      next: () => {
        throw new Error("The file changed after it was attached.");
      },
      onSent: () => undefined,
      signal: new AbortController().signal,
    });
    await expect(unreadable).rejects.toThrow("The file changed after it was attached.");
    server!.stop(true);
    const refused = postChunks(url, { headers, next: () => new Uint8Array(0), onSent: () => undefined, signal: new AbortController().signal });
    await expect(refused).rejects.toThrow();
  });
});
