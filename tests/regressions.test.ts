import assert from "node:assert/strict";
import { test } from "node:test";
import tgtb from "../src/mod.ts";
import { generateEd25519KeyPair, signInitData } from "../src/utils/testing.ts";

const token = "123:secret";
const ok = (result: unknown) => new Response(JSON.stringify({ ok: true, result }));

test("signature-only mode validates an unmodified payload without the bot secret", async () => {
  const keys = await generateEd25519KeyPair();
  const data = await signInitData(token, { user: { id: 1 }, query_id: "q", auth_date: 1 }, { signature_key: keys.private_key });
  const client = tgtb("123", { ed25519_public_key: keys.public_key, init_data_validation: "signature" });
  assert.equal(await client.init_data.isValid(data), true);
  assert.equal(await client.init_data.isValid(data.replace("user=", "user=x")), false);
  assert.equal(await client.init_data.isValid(data.replace(/signature=[^&]+&?/, "")), false);
});

test("stop during webhook deletion prevents polling", async () => {
  let release!: (value: Response) => void;
  let polls = 0;
  const client = tgtb(token, { fetch_fn: async (url) => {
    if (String(url).endsWith("deleteWebhook")) return await new Promise<Response>((resolve) => { release = resolve; });
    polls++;
    return new Response(JSON.stringify({ ok: false, error_code: 401, description: "unexpected poll" }));
  }});
  const next = client.polling.updates().next();
  client.polling.stop();
  release(ok(true));
  assert.equal((await next).done, true);
  assert.equal(polls, 0);
});

test("newer polling startup supersedes an older pending startup", async () => {
  const pending: Array<(value: Response) => void> = [];
  let polls = 0;
  const client = tgtb(token, { fetch_fn: async (url) => {
    if (String(url).endsWith("deleteWebhook")) return await new Promise<Response>((resolve) => pending.push(resolve));
    polls++;
    return ok([{ update_id: 1 }]);
  }});
  const first = client.polling.updates().next();
  const secondIterator = client.polling.updates();
  const second = secondIterator.next();
  pending[1](ok(true));
  assert.equal((await second).value!.update_id, 1);
  pending[0](ok(true));
  assert.equal((await first).done, true);
  assert.equal(polls, 1);
  await secondIterator.return();
});

test("uploads direct and nested files as multipart attachments", async () => {
  let request: RequestInit | undefined;
  const client = tgtb(token, { fetch_fn: async (_url, init) => { request = init; return ok(true); } });
  const photo = new File(["image"], "image.png", { type: "image/png" });
  const thumb = new Blob(["thumb"], { type: "image/jpeg" });
  await client.api.sendMediaGroup({ chat_id: 1, media: [{ type: "photo", media: photo }, { type: "video", media: "id", thumbnail: thumb }] });
  assert.ok(request?.body instanceof FormData);
  const encoded = new Request("https://example.test", request);
  assert.match(encoded.headers.get("content-type")!, /^multipart\/form-data; boundary=/);
  const form = request.body;
  assert.equal(form.get("chat_id"), "1");
  const media = JSON.parse(form.get("media") as string);
  const photoPart = form.get(media[0].media.replace("attach://", "")) as File;
  const thumbPart = form.get(media[1].thumbnail.replace("attach://", "")) as File;
  assert.equal(photoPart.name, "image.png");
  assert.equal(await photoPart.text(), "image");
  assert.equal(await thumbPart.text(), "thumb");
});

test("uploads top-level files directly", async () => {
  let request: RequestInit | undefined;
  const client = tgtb(token, { fetch_fn: async (_url, init) => { request = init; return ok(true); } });
  await client.api.sendPhoto({ chat_id: 1, photo: new File(["image"], "image.png") });
  assert.ok(request?.body instanceof FormData);
  assert.equal((request.body.get("photo") as File).name, "image.png");
});
