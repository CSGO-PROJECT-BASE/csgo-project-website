// developers.example.com (22 Nov 2026): code tabs, copy buttons,
// the side menu and the live "Try it" box. No outside scripts, no storage:
// a key typed into Try it stays in this page's memory only.
"use strict";

(function () {
  const API = "https://api.example.com/v1/partner";

  // ---- JSON colouring -------------------------------------------------------

  function escapeHtml(text) {
    return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function colourJson(text) {
    return escapeHtml(text).replace(
      /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g,
      (match, str, colon, lit, num) => {
        if (str) {
          return colon ? `<span class="j-key">${str}</span>${colon}` : `<span class="j-str">${str}</span>`;
        }
        if (lit) return `<span class="j-lit">${lit}</span>`;
        return `<span class="j-num">${num}</span>`;
      }
    );
  }

  document.querySelectorAll("pre.json").forEach((pre) => {
    pre.innerHTML = colourJson(pre.textContent);
  });

  // ---- copy buttons ---------------------------------------------------------

  // The button that copies a piece of code.
  function copyButton(getText) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "copy";
    button.textContent = "Copy";
    button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(getText());
        button.textContent = "Copied";
        button.classList.add("done");
      } catch {
        button.textContent = "Select and copy";
      }
      setTimeout(() => {
        button.textContent = "Copy";
        button.classList.remove("done");
      }, 1600);
    });
    return button;
  }

  // Plain code blocks (answers and longer examples) get a title bar and copy.
  document.querySelectorAll(".code[data-title]").forEach((block) => {
    const pre = block.querySelector("pre");
    const bar = document.createElement("div");
    bar.className = "code-bar";
    const title = document.createElement("span");
    title.className = "code-title";
    title.textContent = block.dataset.title;
    bar.append(title, copyButton(() => pre.textContent));
    block.prepend(bar);
  });

  // ---- request examples in four languages ------------------------------------

  const LANGUAGES = [
    {
      id: "curl",
      name: "curl",
      make: (url) => `curl -H "Authorization: Bearer YOUR_KEY" \\\n  "${url}"`
    },
    {
      id: "js",
      name: "JavaScript",
      make: (url) =>
        `// Node.js 18 or newer. Keep your key in an environment variable.\n` +
        `const res = await fetch("${url}", {\n` +
        `  headers: { Authorization: "Bearer " + process.env.CS_PARTNER_KEY },\n` +
        `});\n` +
        `const data = await res.json();\n` +
        `if (!data.ok) throw new Error(data.error + ": " + data.message);\n` +
        `console.log(data);`
    },
    {
      id: "python",
      name: "Python",
      make: (url) =>
        `# pip install requests\n` +
        `import os, requests\n\n` +
        `res = requests.get(\n` +
        `    "${url}",\n` +
        `    headers={"Authorization": "Bearer " + os.environ["CS_PARTNER_KEY"]},\n` +
        `    timeout=10,\n` +
        `)\n` +
        `data = res.json()\n` +
        `if not data["ok"]:\n` +
        `    raise Exception(data["error"] + ": " + data["message"])\n` +
        `print(data)`
    },
    {
      id: "php",
      name: "PHP",
      make: (url) =>
        `<?php\n` +
        `$ch = curl_init("${url}");\n` +
        `curl_setopt($ch, CURLOPT_HTTPHEADER, ["Authorization: Bearer " . getenv("CS_PARTNER_KEY")]);\n` +
        `curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);\n` +
        `$data = json_decode(curl_exec($ch), true);\n` +
        `if (!$data["ok"]) { die($data["error"] . ": " . $data["message"]); }\n` +
        `print_r($data);`
    }
  ];

  let chosenLanguage = "curl";
  const tabSets = [];

  function showLanguage(id) {
    chosenLanguage = id;
    tabSets.forEach((set) => set(id));
  }

  document.querySelectorAll(".example[data-path]").forEach((block, index) => {
    const url = API + block.dataset.path;
    block.textContent = "";
    block.classList.add("code");
    const bar = document.createElement("div");
    bar.className = "code-bar";
    bar.setAttribute("role", "tablist");
    bar.setAttribute("aria-label", "Language");
    const panes = {};
    const tabs = {};
    LANGUAGES.forEach((language) => {
      const tab = document.createElement("button");
      tab.type = "button";
      tab.setAttribute("role", "tab");
      tab.id = `ex${index}-${language.id}`;
      tab.textContent = language.name;
      tab.addEventListener("click", () => showLanguage(language.id));
      bar.append(tab);
      tabs[language.id] = tab;
      const pre = document.createElement("pre");
      pre.setAttribute("role", "tabpanel");
      pre.setAttribute("aria-labelledby", tab.id);
      pre.textContent = language.make(url);
      block.append(pre);
      panes[language.id] = pre;
    });
    bar.append(copyButton(() => panes[chosenLanguage].textContent));
    block.prepend(bar);
    const set = (id) => {
      LANGUAGES.forEach((language) => {
        const on = language.id === id;
        tabs[language.id].setAttribute("aria-selected", on ? "true" : "false");
        tabs[language.id].tabIndex = on ? 0 : -1;
        panes[language.id].hidden = !on;
      });
    };
    tabSets.push(set);
    set(chosenLanguage);
  });

  // ---- side menu ---------------------------------------------------------------

  const nav = document.querySelector(".sidenav");
  const toggle = document.querySelector(".menu-toggle");
  if (toggle && nav) {
    toggle.addEventListener("click", () => {
      const open = nav.classList.toggle("open");
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
    });
    nav.querySelectorAll(".menu-lists a").forEach((link) =>
      link.addEventListener("click", () => {
        nav.classList.remove("open");
        toggle.setAttribute("aria-expanded", "false");
      })
    );
  }

  const links = new Map();
  document.querySelectorAll(".sidenav .menu-lists a[href^='#']").forEach((link) => {
    links.set(link.getAttribute("href").slice(1), link);
  });
  if ("IntersectionObserver" in window) {
    const watcher = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          links.forEach((link) => link.removeAttribute("aria-current"));
          const link = links.get(entry.target.id);
          if (link) link.setAttribute("aria-current", "true");
        });
      },
      { rootMargin: "-20% 0px -70% 0px" }
    );
    links.forEach((link, id) => {
      const target = document.getElementById(id);
      if (target) watcher.observe(target);
    });
  }

  // ---- Try it ---------------------------------------------------------------------

  const form = document.getElementById("tryit-form");
  if (!form) return;
  const ROUTES = {
    me: { path: "/me", id: null, settings: "" },
    player: { path: "/players/{id}", id: "steam", settings: "" },
    players: { path: "/players", id: "steamList", settings: "" },
    stats: { path: "/players/{id}/stats", id: "steam", settings: "mode=5v5&season=current" },
    matches: { path: "/players/{id}/matches", id: "steam", settings: "limit=5" },
    match: { path: "/matches/{id}", id: "match", settings: "" },
    bans: { path: "/players/{id}/bans", id: "steam", settings: "" },
    feed: { path: "/bans", id: null, settings: "limit=20" },
    leaderboard: { path: "/leaderboard", id: null, settings: "mode=competitive&limit=10" }
  };
  const routeSelect = form.querySelector("#tryit-route");
  const idField = form.querySelector("#tryit-id-field");
  const idLabel = form.querySelector("#tryit-id-label");
  const idHelp = form.querySelector("#tryit-id-help");
  const idInput = form.querySelector("#tryit-id");
  const settingsInput = form.querySelector("#tryit-settings");
  const keyInput = form.querySelector("#tryit-key");
  const urlLine = document.getElementById("tryit-url");
  const result = document.getElementById("tryit-result");
  const status = document.getElementById("tryit-status");
  const output = document.getElementById("tryit-output");

  function buildUrl() {
    const route = ROUTES[routeSelect.value];
    const id = idInput.value.trim();
    const path = route.path.replace("{id}", encodeURIComponent(id));
    let query = settingsInput.value.trim().replace(/^\?/, "");
    if (route.id === "steamList") {
      query = "steamIds=" + encodeURIComponent(id).replace(/%2C/gi, ",") + (query ? "&" + query : "");
    }
    return API + path + (query ? "?" + query : "");
  }

  function refresh() {
    urlLine.textContent = "GET " + buildUrl();
  }

  function routeChanged() {
    const route = ROUTES[routeSelect.value];
    settingsInput.value = route.settings;
    idField.hidden = route.id === null;
    if (route.id === "match") {
      idLabel.textContent = "Match ID";
      idHelp.textContent = "Copy a matchId from a match history answer, for example mm-1795349400-14#m0.";
      if (!idInput.value.includes("#")) idInput.value = "";
    } else if (route.id === "steamList") {
      idLabel.textContent = "Steam IDs";
      idHelp.textContent = "Up to 25, separated by commas.";
    } else {
      idLabel.textContent = "Steam ID";
      idHelp.textContent = "Any form works: 7656119..., STEAM_1:0:..., [U:1:...] or a profile link.";
      if (idInput.value.includes("#")) idInput.value = "";
    }
    refresh();
  }

  routeSelect.addEventListener("change", routeChanged);
  [idInput, settingsInput].forEach((input) => input.addEventListener("input", refresh));
  routeChanged();

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const key = keyInput.value.trim();
    result.hidden = false;
    if (!key) {
      status.className = "tryit-status fail";
      status.textContent = "Type your partner key first.";
      output.textContent = "";
      return;
    }
    const route = ROUTES[routeSelect.value];
    if (route.id !== null && !idInput.value.trim()) {
      status.className = "tryit-status fail";
      status.textContent = "Fill in the " + idLabel.textContent + " box first.";
      output.textContent = "";
      return;
    }
    status.className = "tryit-status";
    status.textContent = "Sending...";
    output.textContent = "";
    const started = performance.now();
    try {
      const res = await fetch(buildUrl(), { headers: { Authorization: "Bearer " + key } });
      const text = await res.text();
      const took = Math.round(performance.now() - started);
      const left = res.headers.get("X-RateLimit-Remaining");
      status.className = "tryit-status " + (res.ok ? "ok" : "fail");
      status.textContent =
        res.status + " " + (res.ok ? "OK" : "error") + " in " + took + " ms" + (left !== null ? ", " + left + " requests left this minute" : "");
      try {
        output.innerHTML = colourJson(JSON.stringify(JSON.parse(text), null, 2));
      } catch {
        output.textContent = text;
      }
    } catch {
      status.className = "tryit-status fail";
      status.textContent = "Could not reach the API. Check your internet connection. If that is fine, the API may be restarting: try again in a minute.";
    }
  });
})();
