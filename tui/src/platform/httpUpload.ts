/**
 * A POST whose body goes out chunk by chunk over `node:http` / `node:https`, so a large file streams from disk and
 * each chunk the socket takes counts as progress (web's XHR upload progress). `fetch` cannot carry this in the
 * native binary: its `fetch` takes no stream body.
 */
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

export interface ChunkedPost {
  readonly headers: Readonly<Record<string, string>>;
  /** The body's next chunk; an empty chunk ends the body. */
  readonly next: () => Uint8Array;
  /** Hears how many bytes of the body the socket has taken. */
  readonly onSent: (sent: number) => void;
  readonly signal: AbortSignal;
}

/** The response's status. Rejects when the connection fails, `next` throws, or `signal` aborts. */
export function postChunks(url: string, post: ChunkedPost): Promise<number> {
  return new Promise((resolve, reject) => {
    const send = url.startsWith("https:") ? httpsRequest : httpRequest;
    let settled = false;
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      post.signal.removeEventListener("abort", abort);
      finish();
    };
    const request = send(url, { method: "POST", headers: post.headers }, (response) => {
      response.resume();
      settle(() => resolve(response.statusCode ?? 0));
    });
    const abort = () => request.destroy(new Error("Upload aborted"));
    request.on("error", (error) => settle(() => reject(error)));
    if (post.signal.aborted) {
      abort();
      return;
    }
    post.signal.addEventListener("abort", abort, { once: true });
    let sent = 0;
    const pump = () => {
      while (!settled) {
        let chunk: Uint8Array;
        try {
          chunk = post.next();
        } catch (error) {
          request.destroy(error instanceof Error ? error : new Error(String(error)));
          return;
        }
        if (chunk.length === 0) {
          request.end();
          return;
        }
        sent += chunk.length;
        const total = sent;
        if (!request.write(chunk, (error) => error ? undefined : post.onSent(total))) {
          request.once("drain", pump);
          return;
        }
      }
    };
    pump();
  });
}
