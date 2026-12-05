# tgtb

A typed Telegram Bot API client with polling and data validation. Unlike grammY, tgtb has no middleware, context objects, or router. You decide how to handle updates and structure your app.

## Runtimes

The core client uses Web APIs, not Node-specific APIs: `fetch`, Web Crypto, `Blob`, and `FormData`. It is designed to work on [Cloudflare Workers](https://developers.cloudflare.com/workers/runtime-apis/), [AWS Lambda](https://docs.aws.amazon.com/lambda/latest/dg/lambda-nodejs.html) or any js runtime. Check that your runtime supports the required Web Crypto algorithms, especially Ed25519.

For runtimes that handle individual requests, use webhooks instead of a long-running polling loop. Store the bot token as a server-side secret. If your runtime requires it, create the client inside the request handler.

Coding agents can use tgtb without learning framework-specific patterns. Typed methods use Telegram’s names and parameters and return Telegram’s response unchanged.

```sh
npm install @izzqz/tgtb
```

## API

```ts
import tgtb from "@izzqz/tgtb";

const bot = tgtb(process.env.BOT_TOKEN!);

const me = await bot.api.getMe();
if (me.ok) console.log(me.result.username);
else console.error(me.error_code, me.description);

await bot.api.sendMessage({ chat_id: 123, text: "hello" });

// blob and file values use multipart, including inside media arrays
await bot.api.sendPhoto({ chat_id: 123, photo: new Blob([imageBytes]) });

// method urls contain the bot token; keep them private
const url = bot.api.getMe.url;
```

Methods return Telegram’s response, including `ok` and `result` or an error. Network errors and invalid responses can throw. Requests without files use JSON. Types come from `@grammyjs/types` and are also available from `@izzqz/tgtb/types`.

## Polling

```ts
for await (const update of bot.polling.updates({
  timeout: 50,             // seconds
  limit: 100,
  allowed_updates: ["message"],
  delete_webhook: true,    // default
  backoff_min_ms: 1000,
  backoff_max_ms: 30_000,
})) {
  if (update.message?.text) console.log(update.message.text);
}

// stops the loop without aborting an in-flight request
bot.polling.stop();
```

Polling deletes the webhook by default. An update is confirmed when the loop requests the next one. If the handler throws or you use `break`, Telegram can deliver the current update again. Polling retries network errors, 5xx, 409, and 429 with increasing delays. Other 4xx errors throw. Starting another loop stops the previous one.

## Webhooks

Use your HTTP server to receive updates. This example uses standard `Request` and `Response` objects. Connect `webhook` to a POST route on your server.

```ts
import type { Update } from "@izzqz/tgtb/types";

const secret = process.env.WEBHOOK_SECRET;
if (!secret) throw new Error("WEBHOOK_SECRET is required");

const registration = await bot.api.setWebhook({
  url: "https://example.com/telegram",
  secret_token: secret,
});
if (!registration.ok) throw new Error(registration.description);

async function webhook(request: Request): Promise<Response> {
  if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== secret) {
    return new Response("Unauthorized", { status: 401 });
  }

  try {
    const update = await request.json() as Update;
    console.log(update.update_id); // replace with your handler
    return new Response(null, { status: 200 });
  } catch {
    return new Response(null, { status: 500 });
  }
}
```

## Validation

```ts
const bot = tgtb(process.env.BOT_TOKEN!, {
  hash_expiration: 3600, // seconds; disabled by default
});

// validate raw mini app initData and login widget data on the server
await bot.init_data.validate(initData);
await bot.oauth.validate(loginUser);

// isValid returns false instead of throwing
const valid = await bot.init_data.isValid(initData);
```

For third-party Mini App validation, use the bot ID and Telegram’s Ed25519 public key instead of the bot token:

```ts
import { TELEGRAM_ED25519_PUBLIC_KEY } from "@izzqz/tgtb/constants";

const verifier = tgtb("123456", {
  init_data_validation: "signature",
  ed25519_public_key: TELEGRAM_ED25519_PUBLIC_KEY,
  hash_expiration: 3600,
});

await verifier.init_data.validate(initData);
```

In the default `auto` mode, tgtb checks the hash against the bot token if a hash is present. It also checks the signature if a signature is present and a public key is configured. Signature-only mode requires a signature and ignores the hash.

## Retries and rate limits

```ts
const bot = tgtb(process.env.BOT_TOKEN!, {
  max_retries: 3, // default; use 0 to disable
});
```

- **429:** all methods retry up to `max_retries`, using the `retry_after` delay. If the delay is over 60 seconds, tgtb returns the response instead
- **Network errors, invalid responses, and 5xx:** only `get*` methods retry, with increasing delays. Retrying a write could send it twice
- **Other API errors:** tgtb returns the response without retrying

Retries happen after an error; tgtb does not limit request rates in advance. Polling has its own retry delays after API request retries are exhausted.

## Testing

```ts
import { signInitData, signOAuthUser } from "@izzqz/tgtb/utils";

const token = "123456:test-token";
const bot = tgtb(token);
const auth_date = Math.floor(Date.now() / 1000);

const initData = await signInitData(token, {
  user: { id: 1, first_name: "Ada" },
  query_id: "test",
  auth_date,
});
const loginUser = await signOAuthUser(token, {
  id: 1, first_name: "Ada", auth_date,
});

await bot.init_data.validate(initData);
await bot.oauth.validate(loginUser);
```

`@izzqz/tgtb/utils` also provides random bot data, signed test data, Ed25519 keys, and crypto helpers. Random data functions require the optional `@faker-js/faker` package. Pass a custom `fetch_fn` to test API calls without a network.

## Configuration

```ts
const bot = tgtb(process.env.BOT_TOKEN!, {
  fetch_fn: globalThis.fetch,
  base_url: "https://api.telegram.org/bot",
  use_test_mode: false,
  hash_expiration: null,
  ed25519_public_key: null,
  init_data_validation: "auto",
  max_retries: 3,
});
```

The runtime must provide `fetch`, Web Crypto, `Blob`, and `FormData`. Requests use a proxy, data encoding, `fetch`, and response parsing. There is no framework pipeline, but these operations still have a runtime cost.

