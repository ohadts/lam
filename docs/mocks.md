# Mocking third-party APIs

Your application calls an API that is not yours, such as a payment provider. lamctl can stand in for
it in two ways:

- **`http-mock`** answers from files. Record them once from the real API, or write them by hand.
- **`openapi-mock`** answers from an OpenAPI description, without any recording.

## Record and replay

```sh
lamctl install http-mock --as payments-api --with recordTarget=https://sandbox.payments.example
lamctl mock record payments-api
```

lamctl prints the address of the mock. Point your application at it, for example with
`lamctl run -- npm start`: the variable is `PAYMENTS_API_BASE_URL`. Requests go on to the real API,
with your credentials, and its answers come back.

```sh
lamctl mock replay payments-api
git add lam/mocks/payments-api
```

From now on the mock answers by itself, also without a network connection. The recorded files are
the same every time, so recording again only shows real changes in the diff.

### What is saved

- One file per request in `mappings/`. Large answers and pictures are in `__files/`.
- No secrets. lamctl looks for fields such as `Authorization`, `api_key`, `password` or `token` in
  headers, queries and bodies, and for typical formats such as JWTs. Answers contain
  `__LAM_REDACTED__` instead. On replay such a field must be there, with any value.
- No headers that change every time, such as `Date` or `Set-Cookie`.

Review the files before you commit them. lamctl cannot know that `"note": "the code is 1234"` is
secret. Name more fields, or keep fewer headers, in `lam.yaml`:

```yaml
mockRecord:
  redact: [iban, ^customer_ref$] # regular expressions, compared without case
  stripHeaders: [X-Served-By]
  captureHeaders: [X-Tenant] # compare these request headers too
```

If lamctl cannot be sure, for example because the content is an archive or an upload, it saves nothing
and exits with code 3. Earlier files stay as they are. Write such a stub by hand.

### Write a stub by hand

The files use the format of [WireMock](https://wiremock.org/docs/stubbing/):

```json
{
  "request": { "method": "POST", "urlPath": "/v1/charges" },
  "response": { "status": 201, "jsonBody": { "id": "ch_1" } }
}
```

Save it in `lam/mocks/payments-api/mappings/` and run `lamctl mock replay payments-api` to load it.
It wins over a recorded one for the same request.

## Why did my mock not match?

```sh
lamctl mock requests payments-api --unmatched
```

```text
TIME      METHOD  URL                       STATUS  STUB
10:42:07  POST    /v1/charges?currency=USD  404     none

POST /v1/charges?currency=USD
  closest stub: create a charge
  query.currency: expected EUR, got USD
  body.$.amount: expected 5, got 7
```

## From an OpenAPI description

```sh
lamctl install openapi-mock --as petstore --with spec=./api/petstore.yaml
```

`spec` may also be a URL. lamctl downloads the description and everything it refers to once, and locks
their content in `lam.lock`. `lamctl update petstore` accepts a newer version.

The mock answers with the examples of the description, and refuses requests that do not fit it.
Set `dynamic: true` for made-up data, or `validateRequests: false` to accept any request.
