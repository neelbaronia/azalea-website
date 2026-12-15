import { AUDIO_APP_ICON } from "@/lib/audio-branding";

// A standalone form keeps the invitation URL and password out of the site's analytics.
export function gate(message: "" | "incorrect" | "limited" = "") {
  const error = message === "limited"
    ? "Please wait a minute before trying again."
    : message === "incorrect" ? "That password didn’t match. Please try again." : "";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex,nofollow,noarchive">
  <title>Audiobook samples · Azalea</title>
  <link rel="icon" href="${AUDIO_APP_ICON}">
  <style>
    *{box-sizing:border-box}
    body{margin:0;min-height:100vh;min-height:100svh;display:grid;place-items:center;background:#f8f7f3;color:#252924;font:16px/1.45 system-ui,sans-serif}
    main{width:min(430px,100% - 32px);padding:36px 0}
    .brand{display:flex;gap:7px;align-items:center;justify-content:center;margin-bottom:26px;font:bold 28px/1 Georgia,serif;letter-spacing:-1.5px}
    .brand:before{content:"";width:31px;height:31px;border-radius:7px;background:url(${AUDIO_APP_ICON}) center/contain no-repeat}
    form{background:#fffdfa;border:1px solid #deded6;border-radius:22px;box-shadow:0 12px 42px #30221209;padding:clamp(24px,6vw,38px)}
    h1{font:normal clamp(27px,7.5vw,35px)/1.12 Georgia,serif;letter-spacing:-.04em;margin:0 0 28px}
    label{display:block;margin-bottom:8px;font-size:14px;font-weight:550}
    input,button{width:100%;font:inherit;border-radius:10px;min-height:48px}
    input{border:1px solid #bcbdb2;padding:9px 13px;color:inherit;background:white}
    input:focus-visible,button:focus-visible{outline:2px solid #a23d1c;outline-offset:3px}
    button{margin-top:18px;display:flex;align-items:center;justify-content:center;gap:10px;background:#aa421e;color:white;cursor:pointer;border:0;font-weight:550}
    button:hover{background:#8e3517}
    svg{width:16px;fill:currentColor}
    p{font-size:14px;color:#973918;margin:12px 0 0}
  </style>
</head>
<body>
  <main>
    <div class="brand">Azalea</div>
    <form method="post">
      <h1>Audiobook samples</h1>
      <label for="password">Password</label>
      <input id="password" name="password" type="password" required maxlength="128" autocomplete="current-password"${error ? ' aria-invalid="true" aria-describedby="error"' : ""}>
      ${error ? '<p role="alert" id="error">' + error + '</p>' : ""}
      <button type="submit"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 2a1 1 0 0 1 1.5-.86l10 6a1 1 0 0 1 0 1.72l-10 6A1 1 0 0 1 3 14Z"/></svg>Listen to samples</button>
    </form>
  </main>
</body>
</html>`;
}
