# tgtb

Typed Telegram Bot API client with polling and data validation. Unlike grammY, tgtb has no middleware, context objects, or router; update dispatch and application structure are yours.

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

Methods return Telegram’s response envelope; network and malformed-response errors can throw. File-free requests use JSON. Types come from `@grammyjs/types` and are also exported by `@izzqz/tgtb/types`.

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

Polling deletes the webhook by default. An update is acknowledged when the next iteration is requested; `break` or a thrown handler error leaves the current update for redelivery. Network errors, 5xx, 409, and 429 are retried with backoff; other 4xx errors throw. Starting another loop stops the previous one.

## Webhooks

Use your HTTP server to receive updates. This example uses the standard `Request` and `Response` interfaces; connect `webhook` to your server’s POST route.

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

With the default `auto` mode, a present hash is checked against the bot token; a present signature is checked when a public key is configured. Signature-only mode requires a signature and ignores the hash.

## Retries and rate limits

```ts
const bot = tgtb(process.env.BOT_TOKEN!, {
  max_retries: 3, // default; use 0 to disable
});
```

- **429:** all methods retry using `retry_after`, up to `max_retries`; waits over 60 seconds return the response instead
- **Network errors, malformed responses, and 5xx:** only `get*` methods retry, with exponential backoff; retrying writes could duplicate an operation
- **Other API errors:** returned to the caller without retrying

Retries are reactive, not a proactive rate limiter. Polling has its own backoff after request-level retries are exhausted.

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

`@izzqz/tgtb/utils` also exports random bot and signed-data generators, Ed25519 key generation, and crypto helpers. Random generators require the optional `@faker-js/faker` dependency. Inject `fetch_fn` to test API calls without the network.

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

Requires runtime `fetch`, Web Crypto, `Blob`, and `FormData`. Requests use a proxy, serialization, `fetch`, and response parsing—no framework pipeline, but not zero runtime cost.

