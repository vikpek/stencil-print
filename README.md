# Stencil Print

Web app for laying out and printing tattoo stencils on a Phomemo M08F over Web Bluetooth. No backend: everything runs in the browser.

- Import images, turn them into stencils (several styles), move / scale / rotate / duplicate them on an A4 page, print.
- Works in Chrome and Edge (desktop, Android) and in the Bluefy browser on iPad. Needs https or localhost.

Run locally:

    python -m http.server 8377

The M08F protocol is not published; the printer defaults (width, command set) are guesses from sibling Phomemo models and can be changed under the gear button.
