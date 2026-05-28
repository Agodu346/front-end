# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

The `front-end` Node.js/Express service for the Sockshop microservices demo. It serves the static HTML/CSS/JS UI from `public/` and acts as a BFF/proxy that fans out HTTP requests to the backend microservices (`catalogue`, `carts`, `orders`, `user`, `payment`, etc.) and stitches their responses back together.

This is a fork of the Weaveworks Sockshop front-end, customised with Dynatrace tags, a Cloud Foundry manifest, JMeter load tests, and Concourse/Jenkins/Shippable pipelines.

## Commands

Native (Node 10):

```bash
npm install
npm start                         # server.js, listens on $PORT or 8079
npm test                          # mocha + istanbul over test/*_test.js + test/api/*_test.js
npm run coverage                  # cobertura report + JUnit XML in ./results
```

Run a single test file or a single `describe`:

```bash
./node_modules/.bin/_mocha test/helpers_test.js
./node_modules/.bin/_mocha test/api/endpoints_test.js --grep "catalogueUrl"
```

Docker / Make targets (assume Docker + docker-compose available):

```bash
make up        # compose backends, build test image, install deps, run server (port 8080)
make down      # stop server + compose
make dev       # clean, build test image, run server (no backends started)
make test      # run `npm test` inside the test image
make e2e       # run test/e2e/runner.sh inside the test image, needs `make compose` first
make compose   # docker-compose -f test/docker-compose.yml up -d  (brings up all backends)
make clean     # remove the front-end container + image
```

`test/docker-compose.yml` starts the entire Sockshop backend (catalogue/carts/orders/user/payment/shipping/queue-master + their DBs + edge-router) on the `test_default` network — the `server` target attaches to that network so `http://catalogue`, `http://carts`, etc. resolve.

E2E tests use CasperJS+PhantomJS and currently point at a hardcoded hosted URL (`front-end.apps.pcfeu.dev.dynatracelabs.com`). Most are disabled by being renamed `*_xtest.js` (runner globs `*_test.js`); only `catalogue_test.js` runs.

## Architecture

`server.js` is the only entry point. It builds one Express app and:

1. Installs middleware in order: `helpers.rewriteSlash`, `metrics`, static `public/`, session (Redis when `SESSION_REDIS` is set, in-memory otherwise — see `config.js`), `bodyParser.json`, `cookieParser`, `helpers.sessionMiddleware`, `morgan`.
2. Inserts a **chaos middleware** that returns HTTP 500 with probability `global.acmws['response-error-probability']`.
3. Mounts each API module as sub-app: `cart`, `catalogue`, `orders`, `user`. Each module under `api/<name>/index.js` is an `express()` instance exported via `module.exports` and wrapped in an IIFE.
4. Mounts `helpers.errorHandler` last.

### Where backend URLs come from

`api/endpoints.js` builds every upstream URL like `http://catalogue<domain>`, where `<domain>` is `""` by default but can be set via the `--domain=...` CLI flag (parsed in both `server.js` and `helpers/index.js`) or `DOMAIN` env var. With no domain, hostnames must resolve on the container network (the docker-compose / Kubernetes / Cloud Foundry case). With a domain, URLs become e.g. `http://catalogue.apps.pcfeu.dev.dynatracelabs.com` (the Cloud Foundry case — see `manifest.yml`).

If you add a new backend dependency, add its URL here rather than hardcoding in route handlers.

### Customer identity

`helpers.getCustomerId(req, env)` is the single source of truth:

- If `env === "development"` and `?custId=` is in the query string, it wins. There's an explicit `// TODO REMOVE THIS, SECURITY RISK` comment — do not propagate this pattern.
- Otherwise: if cookie `logged_in` is set, return `req.session.customerId`; if not, fall back to `req.session.id`; if neither, throw `"User not logged in."`.

The login/register flow (`api/user/index.js`) sets `req.session.customerId`, then calls `GET /carts/<custId>/merge?sessionId=<sessionId>` on the carts service to merge the anonymous session cart into the customer cart, then sets the `logged_in` cookie to the session id.

`helpers.sessionMiddleware` looks unused/broken (declared with the 4-arg error-handler signature but wired as a normal middleware, and references `res.session` instead of `req.session`). Treat it as legacy; don't expand on it.

### Runtime tunables (`global.acmws`)

`server.js` initialises a global object used as a chaos/latency injection knob:

- `request-latency` — `setTimeout` wrapped around `helpers.simpleHttpRequest`.
- `request-latency-catalogue` — extra latency on `/catalogue*` (defaults to 500ms).
- `response-error-probability` — probability the chaos middleware returns 500.

These are read in `server.js`, `helpers/index.js`, and `api/catalogue/index.js`. They are *not* exposed via any admin endpoint in this codebase — they're mutated by other code (not present here) or fixtures. Don't add new globals; if you need new knobs, expose them via env vars.

### Metrics

`api/metrics/index.js` registers a `prom-client` Histogram (`http_request_duration_seconds`) on `finish`, labelled with `service='front-end'`, `method`, `path`, `status_code`. `path` is reduced to the first segment (`cart`/`catalogue`/`orders`/`user`) so high-cardinality IDs don't leak into labels. `/metrics` exposes the Prometheus scrape endpoint.

### Module conventions

Every JS file in `api/`, `helpers/`, `config.js`, and unit tests is wrapped in `(function (){ 'use strict'; ... }());` and uses comma-first `var` declarations. Routes are added directly to a local `var app = express()` and the app is exported. Keep this style when editing existing files.

Async control flow uses the `async` library's `waterfall`/`parallel` (note: `async@^1.5.2` — the v1 API, not modern async/await). Outbound HTTP uses the `request` library, not `fetch` or `axios`.

## Ports & env vars

- `PORT` — listen port (server.js default `8079`; Dockerfile sets `8080`; manifest expects `8080`).
- `SESSION_REDIS` — any truthy value switches sessions to the Redis store; host is hardcoded to `session-db` in `config.js`.
- `DOMAIN` — appended to backend hostnames (see endpoints).
- `NODE_ENV` — `Dockerfile` sets `production`; the Make target sets `development` (which unlocks the `?custId=` override in `helpers.getCustomerId`).

## Deployment artefacts

- `Dockerfile` — base `node:10-alpine3.9`, runs as `myuser`, `yarn install`, exposes `8080`.
- `manifest/front-end.yml` — Kubernetes Deployment + LoadBalancer Service in `dev` namespace, image `dynatracesockshop/front-end:0.5.0`.
- `manifest.yml` — Cloud Foundry application manifest (`npm start`, nodejs buildpack, PCF Dynatrace domain).
- `Jenkinsfile` — builds → pushes → `kubectl apply -n dev` → Dynatrace deploy event → on `release/*` retag + deploy to staging.
- `Jenkinsfile.performance` — JMeter perf check + Dynatrace perfSig reports.
- `shippable.yml`, `ci/pipeline.yml` — Shippable CI and a Concourse PCF dev/staging/production blue-green pipeline with Dynatrace monspec validation.
- `monspec/`, `jmeter/` — Dynatrace monitoring spec and JMeter load script consumed by the perf pipelines.

The `version` file (`0.5.0`) is read by `Jenkinsfile` to build the image tag.

## Branch policy

Develop on `claude/claude-md-docs-Nnz7c`. Create it locally if absent. Do not push to `master` or any other branch.
