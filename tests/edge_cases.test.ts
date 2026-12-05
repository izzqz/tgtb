import assert from "node:assert/strict";
import { test } from "node:test";
import tgtb from "../src/mod.ts";
import { generateEd25519KeyPair, signInitData, signOAuthUser } from "../src/utils/testing.ts";

const token = "123456:test-token";
const now = 1_707_000_000;
const year = 365 * 24 * 60 * 60;

test("reject malformed API envelopes without retrying writes", async () => {
  for (const payload of [
    [],
    {},
    { ok: "true", result: 1 },
    { ok: true },
    { ok: false, description: "missing code" },
    { ok: false, error_code: "429", description: "wrong type" },
    { ok: false, error_code: 1.5, description: "not an integer" },
    { ok: false, error_code: 429 },
    { ok: false, error_code: 429, description: null },
  ]) {
    let calls = 0;
    const client = tgtb(token, {
      fetch_fn: async () => { calls++; return Response.json(payload); },
    });

    await assert.rejects(
      client.api.sendMessage({ chat_id: 1, text: "test" }),
      /malformed response for sendMessage/,
    );
    assert.equal(calls, 1);
  }
});

test("retry malformed API envelopes for read methods", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"], now: 0 });
  let calls = 0;
  const client = tgtb(token, {
    max_retries: 1,
    fetch_fn: async () => Response.json(++calls === 1 ? [] : { ok: true, result: false }),
  });
  const response = client.api.getMe();
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(100);
  assert.deepStrictEqual(await response, { ok: true, result: false });
  assert.equal(calls, 2);
});

test("accept falsy results in valid API success envelopes", async () => {
  for (const result of [false, 0, "", null]) {
    const client = tgtb(token, {
      fetch_fn: async () => Response.json({ ok: true, result }),
    });
    assert.deepStrictEqual(await client.api.getMe(), { ok: true, result });
  }
});

test("reject signed Mini App data dated one year in the future", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: now * 1000 });
  const initData = await signInitData(token, {
    user: { id: 1 }, query_id: "test", auth_date: now + year,
  });
  const client = tgtb(token, { hash_expiration: 3600 });

  await assert.rejects(client.init_data.validate(initData), /auth_date is in the future/);
  assert.equal(await client.init_data.isValid(initData), false);
  assert.equal(await tgtb(token).init_data.isValid(initData), true);
});

test("reject signed login widget data dated one year in the future", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: now * 1000 });
  const loginUser = await signOAuthUser(token, {
    id: 1, first_name: "Ada", auth_date: now + year,
  });
  const client = tgtb(token, { hash_expiration: 3600 });

  await assert.rejects(client.oauth.validate(loginUser), /auth_date is in the future/);
  assert.equal(await client.oauth.isValid(loginUser), false);
  assert.equal(await tgtb(token).oauth.isValid(loginUser), true);
});

test("reject future Ed25519-signed Mini App data", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: now * 1000 });
  const keys = await generateEd25519KeyPair();
  const initData = await signInitData(token, {
    user: { id: 1 }, query_id: "test", auth_date: now + year,
  }, { signature_key: keys.private_key });
  const client = tgtb("123456", {
    init_data_validation: "signature",
    ed25519_public_key: keys.public_key,
    hash_expiration: 3600,
  });

  await assert.rejects(client.init_data.validate(initData), /auth_date is in the future/);
  assert.equal(await client.init_data.isValid(initData), false);
});

test("accept the current second and reject the next second", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: now * 1000 });
  const client = tgtb(token, { hash_expiration: 3600 });
  const current = await signInitData(token, { user: { id: 1 }, query_id: "test", auth_date: now });
  const future = await signInitData(token, { user: { id: 1 }, query_id: "test", auth_date: now + 1 });

  assert.equal(await client.init_data.isValid(current), true);
  await assert.rejects(client.init_data.validate(future), /auth_date is in the future/);
});
