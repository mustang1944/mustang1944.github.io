# Падежи — Russian case exercises (iPhone web app)

A web app you add to your iPhone home screen. It reads your Anki export, finds the words due in the next 7 days, and asks Claude to write exercises following `prompt.md` (the 30-day case roadmap), with about 80% of the content words taken from those due words.

## How it keeps you practising
- It keeps 2 sets ready for your current roadmap day and 1 for the next day, stored on the phone, so you can practise offline.
- When you finish a set, it immediately starts writing the next one (when online).
- Words used in a finished set count as practised for 5 days. Once every word due this week is practised, new sets continue with the words due next, so there is always something to study.
- Mistakes you mark as "wrong case" or "right case, wrong ending" go into the error log. The 15 most recent are sent with each new set as a warm-up, and Day 29 drills your 3 most frequent types.
- Gate quizzes are scored automatically (13/20 and no part at zero). Passing adds the case and moves you to the next day; failing keeps you on the same day.

## Put it online (free, once)
The app is plain static files. Any HTTPS static host works, for example:
- **GitHub Pages**: create a repository, upload all the files in this folder, then turn on Settings → Pages (branch `main`, folder `/`).
- **Netlify** or **Cloudflare Pages** (free account): drag this folder onto the deploy page.

## Install on iPhone
1. Open the site's address in **Safari**.
2. Tap Share → **Add to Home Screen**.
3. Open it from the home screen and enter your Anthropic API key (from console.anthropic.com). Each person uses their own key; it stays on their phone. Generation is billed to that key.

## Getting your Anki words onto the phone
In Anki on your PC, open the "Auto Export for Claude" add-on config and set `export_folder` to a folder that syncs to your phone (iCloud Drive or OneDrive). Each night's `anki-latest.apkg` then appears in the Files app; in the app, tap **Import a newer export** and pick it. The export must be the legacy format with scheduling (the add-on already does this).

## Files
- `index.html`, `app.js`, `styles.css`: the app
- `prompt.md`: the exercise-generation instructions (edit to change how sets are written)
- `sw.js`: offline cache; `manifest.webmanifest` and `icons/`: home-screen install
