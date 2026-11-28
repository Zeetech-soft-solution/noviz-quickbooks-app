# Noviz AI app for QuickBooks Online: the pages

The pages of the Noviz AI app for QuickBooks Online: the sign-in page, the
chat (`app.html`, `assets/chat.js`), its styles and the Intuit button images.
They are served by the Noviz QuickBooks gateway at `https://noviz.in/qb-api/`.

The pages hold no keys and make no decisions: every call goes to the gateway
(`app/api/*` on the same site), which signs the user in with Intuit, holds the
company's QuickBooks authorization and asks Noviz AI. Text from answers and
tickets is shown as text; the HTML of an answer is sanitised before it is
shown.

| File | What |
|---|---|
| `public/index.html` | Sign-in page (Noviz account or Sign in with Intuit) |
| `public/app.html` | The chat page |
| `public/assets/chat.js` | The chat: questions, answers, the ＋ menu, Companies, Settings |
| `public/assets/support.js` | Support: raise a ticket for Noviz support and follow it (the same view as in every Noviz AI app) |
| `public/assets/noviz-chat.css` | Noviz AI's shared answer styles (the same copy as every Noviz AI app) |
| `public/assets/chat.css`, `site.css` | This app's page styles |
| `public/assets/c2qb_btn*.svg`, `siwi_btn*.svg` | Intuit's Connect to QuickBooks and Sign in with Intuit buttons |

Intuit and QuickBooks are registered trademarks of Intuit Inc. Used with permission.
