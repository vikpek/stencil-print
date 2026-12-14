# Stencil Print

Static web app (no build step, no backend) for laying out and printing tattoo stencils on a Phomemo M08F over Web Bluetooth. Served by GitHub Pages from `main`: https://vikpek.github.io/stencil-print/

## Deploy every change right away

Vik tests on the iPad (Bluefy browser), not on this machine. After every change:

1. Run `python stamp.py`. It writes a new version into `index.html` and `app.js` so the iPad cannot run a stale cached copy; the version shows in the side panel when nothing is selected, under the gear button, and as the first log line.
2. Commit and push to `main` without asking. That is the deployment.
3. Wait until the live page serves the new version (fetch a changed file from the Pages URL and check for the new code; it takes about a minute).
4. Only then report the change as ready, point to the live URL (never `localhost`), and name the version so Vik can check the iPad shows it.

A quick local check before pushing (syntax check, a browser smoke test on `localhost`) is fine, but it does not replace the push and is not what Vik should be sent to.

## Conventions

- Commits use the GitHub no-reply address set in this repo's git config, never the work email.
- Everything shown to the user is metric (cm / mm).
- The M08F protocol is unpublished. Print width (1728 dots) and the command set are unverified guesses, adjustable under the gear button.
