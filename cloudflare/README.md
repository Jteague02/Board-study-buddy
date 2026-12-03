# Cloudflare Worker

One Worker serves the study page and grades answers with Google Gemini.

- `worker.js` is the file to paste into Cloudflare. It already contains `index.html`.
- `worker-source.js` is the grader code without the page.
- `build.mjs` rebuilds `worker.js` after `index.html` or `worker-source.js` changes: `node cloudflare/build.mjs`

## Update the Worker

1. Open `worker.js` on GitHub and use **Copy raw file**.
2. In Cloudflare, open the Worker, choose **Edit code**, select everything, paste, and choose **Deploy**.

The `GEMINI_KEY` secret stays saved when you replace the code.

## Addresses

- `/` the study page
- `/grade` grading (POST only)
- `/status` shows `"keySet":true` when the Gemini key is saved
