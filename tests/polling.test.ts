import assert from "node:assert/strict";
import { beforeEach, describe, it, mock } from "node:test";

import tgtb, { type Client } from "../src/mod.ts";

describe("polling", () => {
  const BOT_TOKEN = "test_token";
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  let client: Client;

  const update = (id: number) => ({ update_id: id, message: { text: "x" } });

  const okUpdates = (updates: object[]) =>
    new Response(JSON.stringify({ ok: true, result: updates }));

  const okTrue = () =>
    new Response(JSON.stringify({ ok: true, result: true }));

  const isDelete = (url: string | URL) =>
    url.toString().endsWith("/deleteWebhook");

  type Call = { url: string; body: object };
  let recordCalls: Call[];

  const recordingFetch =
    (respond: (call: Call, n: number) => Response) =>
    async (input: string | URL, init?: RequestInit) => {
      const call: Call = {
        url: input.toString(),
        body: JSON.parse(init?.body as string),
      };
      const n = recordCalls.push(call);
      return respond(call, n);
    };

  beforeEach(() => {
    recordCalls = [];
    client = tgtb(BOT_TOKEN, {
      fetch_fn: async () => okUpdates([]),
    });
  });

  it("delete the webhook by default, then poll", async () => {
    client = tgtb(BOT_TOKEN, {
      fetch_fn: recordingFetch(({ url }) =>
        isDelete(url) ? okTrue() : okUpdates([update(1)]),
      ),
    });

    const iterator = client.polling.updates();
    const { value } = await iterator.next();
    assert.equal(value!.update_id, 1);
    await iterator.return();

    assert.match(recordCalls[0].url, /\/deleteWebhook$/);
    assert.match(recordCalls[1].url, /\/getUpdates$/);
    assert.deepStrictEqual(recordCalls[1].body, { timeout: 50 });
  });

  it("skip the webhook deletion when disabled", async () => {
    client = tgtb(BOT_TOKEN, {
      fetch_fn: recordingFetch(({ url }) =>
        isDelete(url) ? okTrue() : okUpdates([update(1)]),
      ),
    });

    const iterator = client.polling.updates({ delete_webhook: false });
    const { value } = await iterator.next();
    assert.equal(value!.update_id, 1);
    await iterator.return();

    assert.equal(recordCalls.length, 1);
    assert.match(recordCalls[0].url, /\/getUpdates$/);
  });

  it("throw when deleteWebhook fails", async () => {
    client = tgtb(BOT_TOKEN, {
      fetch_fn: async () =>
        new Response(
          JSON.stringify({
            ok: false,
            error_code: 409,
            description: "conflict",
          }),
        ),
    });

    await assert.rejects(
      () => client.polling.updates().next(),
      /deleteWebhook failed: conflict/,
    );
  });

  it("propagate a network failure while deleting the webhook", async () => {
    const failure = new Error("webhook deletion failed");
    client = tgtb(BOT_TOKEN, {
      fetch_fn: async () => { throw failure; },
    });
    await assert.rejects(client.polling.updates().next(), failure);
  });

  it("yield updates and advance the offset across polls", async () => {
    let getUpdatesCalls = 0;
    client = tgtb(BOT_TOKEN, {
      fetch_fn: recordingFetch(({ url }) => {
        if (isDelete(url)) return okTrue();
        getUpdatesCalls += 1;
        return okUpdates(getUpdatesCalls === 1 ? [update(5), update(6)] : [update(9)]);
      }),
    });

    const received: number[] = [];
    for await (const u of client.polling.updates()) {
      received.push(u.update_id);
      if (u.update_id === 9) break;
    }

    assert.deepStrictEqual(received, [5, 6, 9]);
    const polls = recordCalls.filter((c) => !isDelete(c.url));
    assert.deepStrictEqual(polls[0].body, { timeout: 50 });
    assert.deepStrictEqual(polls[1].body, { timeout: 50, offset: 7 });
    assert.equal(polls.length, 2);
  });

  it("not advance the offset until the consumer asks for the next update", async () => {
    client = tgtb(BOT_TOKEN, {
      fetch_fn: recordingFetch(({ url }) =>
        isDelete(url) ? okTrue() : okUpdates([update(1)]),
      ),
    });

    const iterator = client.polling.updates()[Symbol.asyncIterator]();
    await iterator.next();
    await iterator.return();

    const polls = recordCalls.filter((c) => !isDelete(c.url));
    assert.deepStrictEqual(polls, [{ url: polls[0].url, body: { timeout: 50 } }]);
  });

  it("pass timeout, limit and allowed_updates", async () => {
    client = tgtb(BOT_TOKEN, {
      fetch_fn: recordingFetch(({ url }) =>
        isDelete(url) ? okTrue() : okUpdates([update(1)]),
      ),
    });

    const iterator = client.polling.updates({
      delete_webhook: false,
      timeout: 10,
      limit: 1,
      allowed_updates: ["message"],
    });
    const { value } = await iterator.next();
    assert.equal(value!.update_id, 1);
    await iterator.return();

    assert.deepStrictEqual(recordCalls[0].body, {
      timeout: 10,
      limit: 1,
      allowed_updates: ["message"],
    });
  });

  it("back off on an error response and continue", async () => {
    mock.timers.enable({ apis: ["setTimeout"], now: 0 });
    try {
      let getUpdatesCalls = 0;
      client = tgtb(BOT_TOKEN, {
        fetch_fn: recordingFetch(({ url }) => {
          if (isDelete(url)) return okTrue();
          getUpdatesCalls += 1;
          if (getUpdatesCalls === 1) {
            return new Response(
              JSON.stringify({
                ok: false,
                error_code: 502,
                description: "Bad Gateway",
              }),
            );
          }
          return okUpdates([update(1)]);
        }),
        // isolate the polling backoff from the per-request retries
        max_retries: 0,
      });

      const iterator = client.polling.updates();
      const next = iterator.next();
      await flush();
      mock.timers.tick(1000);
      await flush();
      const { value, done } = await next;
      assert.equal(done, false);
      assert.equal(value!.update_id, 1);
      await iterator.return();

      const polls = recordCalls.filter((c) => !isDelete(c.url));
      assert.equal(polls.length, 2);
    } finally {
      mock.timers.reset();
    }
  });

  it("use custom backoff timings", async () => {
    mock.timers.enable({ apis: ["setTimeout"], now: 0 });
    try {
      let getUpdatesCalls = 0;
      client = tgtb(BOT_TOKEN, {
        fetch_fn: recordingFetch(({ url }) => {
          if (isDelete(url)) return okTrue();
          getUpdatesCalls += 1;
          if (getUpdatesCalls <= 2) {
            return new Response(
              JSON.stringify({
                ok: false,
                error_code: 502,
                description: "Bad Gateway",
              }),
            );
          }
          return okUpdates([update(1)]);
        }),
        // isolate the polling backoff from the per-request retries
        max_retries: 0,
      });

      const waits: number[] = [];
      const iterator = client.polling.updates({
        backoff_min_ms: 100,
        backoff_max_ms: 150,
      });
      const next = iterator.next();
      await flush();
      // first failure waits backoff_min_ms
      mock.timers.tick(100);
      await flush();
      // second failure waits min(200, backoff_max_ms)
      mock.timers.tick(150);
      await flush();
      const { value, done } = await next;
      assert.equal(done, false);
      assert.equal(value!.update_id, 1);
      await iterator.return();

      const polls = recordCalls.filter((c) => !isDelete(c.url));
      assert.equal(polls.length, 3);
    } finally {
      mock.timers.reset();
    }
  });

  it("abort an in-flight long poll on stop without retrying", async () => {
    let calls = 0;
    let started!: () => void;
    const polling = new Promise<void>((resolve) => { started = resolve; });
    client = tgtb(BOT_TOKEN, {
      fetch_fn: async (_input, init) => {
        calls++;
        started();
        return await new Promise<Response>((_resolve, reject) => {
          init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true });
        });
      },
    });

    const next = client.polling.updates({ delete_webhook: false }).next();
    await polling;
    client.polling.stop();
    assert.equal((await next).done, true);
    assert.equal(calls, 1);
  });

  for (const deleteWebhook of [true, false]) {
    it(`stop while ${deleteWebhook ? "webhook deletion" : "polling"} ignores abort`, async () => {
      let release!: (response: Response) => void;
      let calls = 0;
      client = tgtb(BOT_TOKEN, {
        fetch_fn: async () => {
          calls++;
          return await new Promise<Response>((resolve) => { release = resolve; });
        },
      });
      const next = client.polling.updates({ delete_webhook: deleteWebhook }).next();
      client.polling.stop();
      assert.equal((await next).done, true);
      release(deleteWebhook ? okTrue() : okUpdates([update(1)]));
      await flush();
      assert.equal(calls, 1);
    });
  }

  for (const deleteWebhook of [true, false]) {
    it(`stop as ${deleteWebhook ? "webhook deletion" : "polling"} finishes`, async () => {
      let calls = 0;
      client = tgtb(BOT_TOKEN, {
        fetch_fn: async (_input, init) => {
          calls++;
          const signal = init!.signal!;
          const remove = signal.removeEventListener.bind(signal);
          // stop between the request settling and the polling loop resuming
          signal.removeEventListener = (...args) => {
            remove(...args);
            queueMicrotask(() => client.polling.stop());
          };
          return deleteWebhook ? okTrue() : okUpdates([update(1)]);
        },
      });
      assert.equal((await client.polling.updates({ delete_webhook: deleteWebhook }).next()).done, true);
      assert.equal(calls, 1);
    });
  }

  it("stop while a custom response body ignores cancellation", async () => {
    let started!: () => void;
    let release!: (value: unknown) => void;
    const reading = new Promise<void>((resolve) => { started = resolve; });
    client = tgtb(BOT_TOKEN, {
      fetch_fn: async () => {
        const response = new Response();
        response.json = () => {
          started();
          return new Promise((resolve) => { release = resolve; });
        };
        return response;
      },
    });
    const next = client.polling.updates({ delete_webhook: false }).next();
    await reading;
    client.polling.stop();
    assert.equal((await next).done, true);
    release({ ok: true, result: [update(1)] });
    await flush();
  });

  it("stop while reading a response body that honors cancellation", async () => {
    let started!: () => void;
    const reading = new Promise<void>((resolve) => { started = resolve; });
    let calls = 0;
    client = tgtb(BOT_TOKEN, {
      fetch_fn: async (_input, init) => {
        calls++;
        const response = new Response();
        response.json = () => new Promise((_resolve, reject) => {
          init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true });
          started();
        });
        return response;
      },
    });
    const next = client.polling.updates({ delete_webhook: false }).next();
    await reading;
    client.polling.stop();
    assert.equal((await next).done, true);
    await flush();
    assert.equal(calls, 1);
  });

  it("ignore a late rejection from a stopped custom fetch", async () => {
    let reject!: (error: Error) => void;
    client = tgtb(BOT_TOKEN, {
      fetch_fn: async () => await new Promise<Response>((_resolve, fail) => { reject = fail; }),
    });
    const next = client.polling.updates({ delete_webhook: false }).next();
    client.polling.stop();
    assert.equal((await next).done, true);
    reject(new Error("late failure"));
    await flush();
  });

  it("start a new loop while the old fetch ignores cancellation", async () => {
    let release!: (response: Response) => void;
    let calls = 0;
    client = tgtb(BOT_TOKEN, {
      fetch_fn: async () => {
        if (++calls === 1) return await new Promise<Response>((resolve) => { release = resolve; });
        return okUpdates([update(2)]);
      },
    });
    const first = client.polling.updates({ delete_webhook: false }).next();
    const second = client.polling.updates({ delete_webhook: false });
    const secondUpdate = second.next();
    assert.equal((await first).done, true);
    assert.equal((await secondUpdate).value!.update_id, 2);
    release(Response.json({ ok: false, error_code: 500, description: "server error" }));
    await flush();
    assert.equal(calls, 2);
    await second.return();
  });

  it("stop if fetch cancels synchronously before returning", async () => {
    client = tgtb(BOT_TOKEN, {
      fetch_fn: async () => {
        client.polling.stop();
        throw new Error("stopped");
      },
    });
    assert.equal((await client.polling.updates({ delete_webhook: false }).next()).done, true);
    await flush();
  });

  it("propagate an error thrown into a stopped iterator", async () => {
    client = tgtb(BOT_TOKEN, {
      fetch_fn: async () => okUpdates([update(1)]),
    });
    const iterator = client.polling.updates({ delete_webhook: false });
    await iterator.next();
    client.polling.stop();
    const error = new Error("handler failed");
    await assert.rejects(iterator.throw(error), error);
  });

  it("abort a pending webhook deletion on stop", async () => {
    let started!: () => void;
    const deleting = new Promise<void>((resolve) => { started = resolve; });
    client = tgtb(BOT_TOKEN, {
      fetch_fn: async (_input, init) => {
        started();
        return await new Promise<Response>((_resolve, reject) => {
          init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true });
        });
      },
    });
    const next = client.polling.updates().next();
    await deleting;
    client.polling.stop();
    assert.equal((await next).done, true);
  });

  it("interrupt a request-level rate limit delay on stop", async () => {
    mock.timers.enable({ apis: ["setTimeout"], now: 0 });
    try {
      let calls = 0;
      client = tgtb(BOT_TOKEN, {
        fetch_fn: async () => {
          calls++;
          return Response.json({ ok: false, error_code: 429, description: "rate limited", parameters: { retry_after: 30 } });
        },
      });
      const next = client.polling.updates({ delete_webhook: false }).next();
      await flush();
      client.polling.stop();
      assert.equal((await next).done, true);
      assert.equal(calls, 1);
    } finally {
      mock.timers.reset();
    }
  });

  it("abort an older long poll when a new loop starts", async () => {
    let started!: () => void;
    const polling = new Promise<void>((resolve) => { started = resolve; });
    let calls = 0;
    client = tgtb(BOT_TOKEN, {
      fetch_fn: async (_input, init) => {
        if (++calls > 1) return okUpdates([update(2)]);
        started();
        return await new Promise<Response>((_resolve, reject) => {
          init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true });
        });
      },
    });
    const first = client.polling.updates({ delete_webhook: false }).next();
    await polling;
    const second = client.polling.updates({ delete_webhook: false });
    assert.equal((await second.next()).value!.update_id, 2);
    assert.equal((await first).done, true);
    await second.return();
  });

  it("interrupt a polling retry delay on stop", async () => {
    mock.timers.enable({ apis: ["setTimeout"], now: 0 });
    try {
      let calls = 0;
      client = tgtb(BOT_TOKEN, {
        max_retries: 0,
        fetch_fn: async () => {
          calls++;
          throw new TypeError("fetch failed");
        },
      });
      const next = client.polling.updates({ delete_webhook: false }).next();
      await flush();
      client.polling.stop();
      assert.equal((await next).done, true);
      assert.equal(calls, 1);
    } finally {
      mock.timers.reset();
    }
  });

  it("deliver the in-flight batch and not fetch again after stop", async () => {
    let getUpdatesCalls = 0;
    client = tgtb(BOT_TOKEN, {
      fetch_fn: recordingFetch(({ url }) => {
        if (isDelete(url)) return okTrue();
        getUpdatesCalls += 1;
        return okUpdates(getUpdatesCalls === 1 ? [update(1)] : []);
      }),
    });

    const received: number[] = [];
    const iterator = client.polling.updates();
    for await (const u of iterator) {
      received.push(u.update_id);
      client.polling.stop();
    }

    assert.deepStrictEqual(received, [1]);
    const polls = recordCalls.filter((c) => !isDelete(c.url));
    assert.equal(polls.length, 1);
  });

  it("keep polling through a network error", async () => {
    mock.timers.enable({ apis: ["setTimeout"], now: 0 });
    try {
      let getUpdatesCalls = 0;
      client = tgtb(BOT_TOKEN, {
        fetch_fn: recordingFetch(({ url }) => {
          if (isDelete(url)) return okTrue();
          getUpdatesCalls += 1;
          if (getUpdatesCalls === 1) throw new TypeError("fetch failed");
          return okUpdates([update(1)]);
        }),
        max_retries: 0,
      });

      const iterator = client.polling.updates();
      const next = iterator.next();
      await flush();
      mock.timers.tick(1000);
      await flush();
      const { value } = await next;
      assert.equal(value!.update_id, 1);
      await iterator.return();
    } finally {
      mock.timers.reset();
    }
  });

  it("throw on an unrecoverable error", async () => {
    client = tgtb(BOT_TOKEN, {
      fetch_fn: async (input) =>
        isDelete(input as string) ? okTrue() : new Response(
          JSON.stringify({ ok: false, error_code: 401, description: "Unauthorized" }),
        ),
    });

    await assert.rejects(
      client.polling.updates().next(),
      /getUpdates failed: Unauthorized/,
    );
  });

  it("stop mid-batch without confirming unrequested updates", async () => {
    client = tgtb(BOT_TOKEN, {
      fetch_fn: recordingFetch(({ url }) =>
        isDelete(url) ? okTrue() : okUpdates([update(1), update(2), update(3)])
      ),
    });

    const received: number[] = [];
    for await (const u of client.polling.updates()) {
      received.push(u.update_id);
      client.polling.stop();
    }

    assert.deepStrictEqual(received, [1]);
    const polls = recordCalls.filter((c) => !isDelete(c.url));
    assert.equal(polls.length, 1);
    assert.deepStrictEqual(polls[0].body, { timeout: 50 });
  });

  it("leave the batch unconfirmed on break", async () => {
    client = tgtb(BOT_TOKEN, {
      fetch_fn: recordingFetch(({ url }) =>
        isDelete(url) ? okTrue() : okUpdates([update(1), update(2), update(3)])
      ),
    });

    for await (const u of client.polling.updates()) {
      if (u.update_id === 2) break;
    }

    const polls = recordCalls.filter((c) => !isDelete(c.url));
    assert.equal(polls.length, 1);
    assert.deepStrictEqual(polls[0].body, { timeout: 50 });
  });

  it("redeliver handled updates that were not confirmed before break", async () => {
    let pending = [update(1), update(2)];
    client = tgtb(BOT_TOKEN, {
      fetch_fn: async (_input, init) => {
        const { offset } = JSON.parse(init!.body as string);
        if (offset !== undefined) pending = pending.filter((item) => item.update_id >= offset);
        return okUpdates(pending);
      },
    });
    const first = client.polling.updates({ delete_webhook: false });
    assert.equal((await first.next()).value!.update_id, 1);
    assert.equal((await first.next()).value!.update_id, 2);
    await first.return();

    const second = client.polling.updates({ delete_webhook: false });
    assert.equal((await second.next()).value!.update_id, 1);
    await second.return();
  });

  it("stop the previous loop when a new one starts", async () => {
    client = tgtb(BOT_TOKEN, {
      fetch_fn: async (input) =>
        isDelete(input as string) ? okTrue() : okUpdates([update(1), update(2)]),
    });

    const first = client.polling.updates();
    assert.equal((await first.next()).value!.update_id, 1);

    const second = client.polling.updates();
    assert.equal((await second.next()).value!.update_id, 1);

    assert.equal((await first.next()).done, true);
    await second.return();
  });
});
