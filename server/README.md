# The Claude server

The Loopwise site is public, so an API key placed in it could be copied by anyone. This small Cloudflare Worker keeps the key and passes knitting requests on to Claude. Visitors never see the key and do not need one.

## Set it up

You need a Cloudflare account (the free plan is enough) and an API key from https://platform.claude.com/keys/api-keys. Give the key its own workspace with a monthly spend limit: that limit holds even if this code has a mistake.

    cd server
    npm install
    npx wrangler login
    npx wrangler deploy
    npx wrangler secret put ANTHROPIC_API_KEY

The last command asks for the key without showing it. Never write the key in a file here.

Then put the address that `deploy` printed into the `loopwise-server` tag in `app/index.html` and push.

## Limits

They are in `wrangler.jsonc`; run `npx wrangler deploy` after a change.

| Setting | Meaning | Now |
|---|---|---|
| `DAILY_USD` | the most everybody together may spend in a day | 2 |
| `MONTHLY_USD` | the same for a month | 30 |
| `VISITOR_DAILY_USD` | after spending this much in a day, a visitor has to wait | 1 |
| `ALLOWED_ORIGINS` | the sites that may use the server | the GitHub Pages site |

Each request sets aside the most it could cost before it starts, so the daily and monthly limits also hold when many people ask at once. Prices are in `src/rules.js`, for Claude Opus 5.6.

`ALLOWED_ORIGINS` stops other web pages, not a script that pretends to be the site. The spending limits are what protects you.

To stop everything at once: `npx wrangler secret delete ANTHROPIC_API_KEY`.

## What is kept

Amounts spent, and for the current day a scrambled form of each visitor's address, to count their share. Patterns, photos and questions are not stored or logged here. They are sent to Anthropic, which keeps API data for 30 days for this model.

## Tests

    node test/server.test.js
    node test/server.ui.test.js

They run the server on your own computer against a stand-in for Anthropic's API, so they need no key and cost nothing.
