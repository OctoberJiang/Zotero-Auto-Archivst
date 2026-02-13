/* global APP_SHUTDOWN, Components, ChromeUtils */

var { Services } = ChromeUtils.import("resource://gre/modules/Services.jsm");

const PREF_ROOT = "extensions.zoteroautoarchivst";
const LOGIN_HOST = "chrome://zoteroautoarchivst";
const LOGIN_REALM = "zotero-auto-archivst-auth";
const OAUTH_PENDING_PREF = `${PREF_ROOT}.oauth_pending`;
const OAUTH_CONFIG_PREF = `${PREF_ROOT}.oauth_config`;
const CLASSIFY_OPTIONS_PREF = `${PREF_ROOT}.classify_options`;

let chromeHandle = null;
let plugin = null;
let rootURI = null;

function install() {}
function uninstall() {}

async function startup(data) {
  rootURI = data.resourceURI ? data.resourceURI.spec : data.rootURI;
  registerChrome(data);
  await waitForZotero();
  plugin = new ZoteroAutoArchivstPlugin(rootURI);
  await plugin.startup();
}

function shutdown(_data, reason) {
  if (reason === APP_SHUTDOWN) {
    return;
  }
  if (plugin) {
    plugin.shutdown();
    plugin = null;
  }
  if (chromeHandle) {
    chromeHandle.destruct();
    chromeHandle = null;
  }
}

function registerChrome(data) {
  const aomStartup = Components.classes[
    "@mozilla.org/addons/addon-manager-startup;1"
  ].getService(Components.interfaces.amIAddonManagerStartup);
  const baseURI = data.resourceURI || Services.io.newURI(data.rootURI);
  const manifestURI = Services.io.newURI("manifest.json", null, baseURI);
  chromeHandle = aomStartup.registerChrome(manifestURI, [
    ["content", "zoteroautoarchivst", "chrome/content/"]
  ]);
}

async function waitForZotero() {
  for (let i = 0; i < 100; i += 1) {
    if (globalThis.Zotero && Zotero.initializationPromise) {
      await Zotero.initializationPromise;
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error("Zotero did not initialize in time.");
}

class ZoteroAutoArchivstPlugin {
  constructor(addonRootURI) {
    this.addonRootURI = addonRootURI;
    this.menuIDs = new Set();
    this.windowListener = {
      onOpenWindow: xulWindow => {
        const win = xulWindow.docShell.domWindow;
        win.addEventListener(
          "load",
          () => {
            this.injectMenu(win);
          },
          { once: true }
        );
      },
      onCloseWindow: () => {},
      onWindowTitleChange: () => {}
    };
  }

  async startup() {
    Services.wm.addListener(this.windowListener);
    const enumerator = Services.wm.getEnumerator("navigator:browser");
    while (enumerator.hasMoreElements()) {
      const win = enumerator.getNext();
      this.injectMenu(win);
    }
  }

  shutdown() {
    Services.wm.removeListener(this.windowListener);
    const enumerator = Services.wm.getEnumerator("navigator:browser");
    while (enumerator.hasMoreElements()) {
      const win = enumerator.getNext();
      this.removeMenu(win);
    }
  }

  injectMenu(win) {
    if (!win || !win.document || !win.ZoteroPane) {
      return;
    }

    const doc = win.document;
    const popup =
      doc.getElementById("menu_ToolsPopup") ||
      doc.getElementById("menuToolsPopup") ||
      doc.getElementById("menu_Tools_Popup");

    if (!popup) {
      return;
    }

    const menuID = "zaa-tools-menu";
    if (doc.getElementById(menuID)) {
      return;
    }

    const menu = doc.createXULElement("menu");
    menu.id = menuID;
    menu.setAttribute("label", "Auto Archivst");

    const menupopup = doc.createXULElement("menupopup");

    const controlItem = doc.createXULElement("menuitem");
    controlItem.setAttribute("label", "Open Control Panel");
    controlItem.addEventListener("command", () => this.openControlPanel(win));

    const classifyItem = doc.createXULElement("menuitem");
    classifyItem.setAttribute("label", "Classify Selected Items");
    classifyItem.addEventListener("command", () => {
      const options = this.getClassifyOptions();
      this.classifySelected(win, options);
    });

    menupopup.appendChild(controlItem);
    menupopup.appendChild(classifyItem);
    menu.appendChild(menupopup);
    popup.appendChild(menu);

    this.menuIDs.add(menuID);
    win.Zotero.ZAAPlugin = this;
  }

  removeMenu(win) {
    if (!win || !win.document) {
      return;
    }
    const menu = win.document.getElementById("zaa-tools-menu");
    if (menu && menu.parentNode) {
      menu.parentNode.removeChild(menu);
    }
    if (win.Zotero && win.Zotero.ZAAPlugin === this) {
      delete win.Zotero.ZAAPlugin;
    }
  }

  openControlPanel(win) {
    win.openDialog(
      "chrome://zoteroautoarchivst/content/dialog.xhtml",
      "ZAAControl",
      "chrome,centerscreen,resizable,modal",
      { plugin: this }
    );
  }

  getAuthMeta() {
    const raw = Services.prefs.getStringPref(`${PREF_ROOT}.auth_meta`, "");
    if (!raw) {
      return {
        provider: "claude",
        method: "api_key",
        account: ""
      };
    }
    try {
      return JSON.parse(raw);
    } catch (_err) {
      return {
        provider: "claude",
        method: "api_key",
        account: ""
      };
    }
  }

  saveAuth({ provider, method, secret, account }) {
    const meta = {
      provider,
      method,
      account: account || "",
      updatedAt: new Date().toISOString()
    };
    Services.prefs.setStringPref(`${PREF_ROOT}.auth_meta`, JSON.stringify(meta));

    if (method === "gui") {
      this.clearSecret(provider, method);
      return;
    }

    if (!secret || !secret.trim()) {
      throw new Error("Secret is required for API key or OAuth token mode.");
    }

    this.upsertSecret(provider, method, secret.trim());
  }

  clearAuth(provider, method) {
    this.clearSecret(provider, method);
    Services.prefs.clearUserPref(`${PREF_ROOT}.auth_meta`);
  }

  getSecret(provider, method) {
    const username = this.authUsername(provider, method);
    const found = Services.logins
      .findLogins({}, LOGIN_HOST, null, LOGIN_REALM)
      .find(l => l.username === username);
    return found ? found.password : "";
  }

  upsertSecret(provider, method, secret) {
    const username = this.authUsername(provider, method);
    const existing = Services.logins
      .findLogins({}, LOGIN_HOST, null, LOGIN_REALM)
      .find(l => l.username === username);

    const nsLoginInfo = new Components.Constructor(
      "@mozilla.org/login-manager/loginInfo;1",
      Components.interfaces.nsILoginInfo,
      "init"
    );
    const loginInfo = new nsLoginInfo(
      LOGIN_HOST,
      null,
      LOGIN_REALM,
      username,
      secret,
      "",
      ""
    );

    if (existing) {
      Services.logins.modifyLogin(existing, loginInfo);
    } else {
      Services.logins.addLogin(loginInfo);
    }
  }

  clearSecret(provider, method) {
    const username = this.authUsername(provider, method);
    const existing = Services.logins
      .findLogins({}, LOGIN_HOST, null, LOGIN_REALM)
      .find(l => l.username === username);
    if (existing) {
      Services.logins.removeLogin(existing);
    }
  }

  authUsername(provider, method) {
    return `${provider}:${method}`;
  }

  getClassifyOptions() {
    const raw = Services.prefs.getStringPref(CLASSIFY_OPTIONS_PREF, "");
    const defaults = {
      byYear: false,
      byJournal: false,
      byDirection: true,
      allowCreateDirection: false
    };
    if (!raw) {
      return defaults;
    }
    try {
      const parsed = JSON.parse(raw);
      return {
        byYear: Boolean(parsed.byYear),
        byJournal: Boolean(parsed.byJournal),
        byDirection: Boolean(parsed.byDirection),
        allowCreateDirection: Boolean(parsed.allowCreateDirection)
      };
    } catch (_err) {
      return defaults;
    }
  }

  saveClassifyOptions(options) {
    const normalized = {
      byYear: Boolean(options.byYear),
      byJournal: Boolean(options.byJournal),
      byDirection: Boolean(options.byDirection),
      allowCreateDirection: Boolean(options.allowCreateDirection)
    };
    Services.prefs.setStringPref(CLASSIFY_OPTIONS_PREF, JSON.stringify(normalized));
  }

  getOAuthConfig(provider) {
    const raw = Services.prefs.getStringPref(OAUTH_CONFIG_PREF, "");
    const all = raw ? this.safeParseJSON(raw, {}) : {};
    const defaults = this.getDefaultOAuthConfig(provider);
    return {
      ...defaults,
      ...(all[provider] || {})
    };
  }

  saveOAuthConfig(provider, config) {
    const raw = Services.prefs.getStringPref(OAUTH_CONFIG_PREF, "");
    const all = raw ? this.safeParseJSON(raw, {}) : {};
    all[provider] = {
      clientId: config.clientId || "",
      scope: config.scope || "",
      authURL: config.authURL || "",
      tokenURL: config.tokenURL || "",
      redirectURI: config.redirectURI || ""
    };
    Services.prefs.setStringPref(OAUTH_CONFIG_PREF, JSON.stringify(all));
  }

  getDefaultOAuthConfig(provider) {
    if (provider === "gemini") {
      return {
        clientId: "",
        scope: "https://www.googleapis.com/auth/cloud-platform",
        authURL: "https://accounts.google.com/o/oauth2/v2/auth",
        tokenURL: "https://oauth2.googleapis.com/token",
        redirectURI: "http://127.0.0.1"
      };
    }
    return {
      clientId: "",
      scope: "",
      authURL: "",
      tokenURL: "",
      redirectURI: "http://127.0.0.1"
    };
  }

  async startOAuth(provider, config) {
    const normalizedProvider = (provider || "").trim().toLowerCase();
    if (!["claude", "codex", "gemini"].includes(normalizedProvider)) {
      throw new Error("Unsupported provider for OAuth.");
    }
    if (!config.clientId || !config.authURL || !config.tokenURL || !config.redirectURI) {
      throw new Error("OAuth requires clientId, authURL, tokenURL and redirectURI.");
    }

    const state = this.randomHex(24);
    const codeVerifier = this.randomHex(32);
    const codeChallenge = await this.sha256Base64URL(codeVerifier);

    Services.prefs.setStringPref(
      OAUTH_PENDING_PREF,
      JSON.stringify({
        provider: normalizedProvider,
        state,
        codeVerifier,
        config: {
          clientId: config.clientId,
          scope: config.scope || "",
          authURL: config.authURL,
          tokenURL: config.tokenURL,
          redirectURI: config.redirectURI
        },
        createdAt: Date.now()
      })
    );

    const authURL = new URL(config.authURL);
    authURL.searchParams.set("response_type", "code");
    authURL.searchParams.set("client_id", config.clientId);
    authURL.searchParams.set("redirect_uri", config.redirectURI);
    authURL.searchParams.set("state", state);
    if (config.scope) {
      authURL.searchParams.set("scope", config.scope);
    }
    authURL.searchParams.set("code_challenge", codeChallenge);
    authURL.searchParams.set("code_challenge_method", "S256");
    authURL.searchParams.set("access_type", "offline");
    authURL.searchParams.set("prompt", "consent");

    this.openExternalURL(authURL.toString());
    return {
      state,
      authURL: authURL.toString()
    };
  }

  async completeOAuth(codeOrRedirectURL) {
    const pendingRaw = Services.prefs.getStringPref(OAUTH_PENDING_PREF, "");
    if (!pendingRaw) {
      throw new Error("No pending OAuth flow. Please click Start OAuth first.");
    }
    const pending = this.safeParseJSON(pendingRaw, null);
    if (!pending) {
      throw new Error("Invalid pending OAuth data.");
    }

    const parsed = this.parseOAuthInput(codeOrRedirectURL);
    const code = parsed.code;
    const state = parsed.state;
    if (!code) {
      throw new Error("Cannot parse authorization code from input.");
    }
    if (state && state !== pending.state) {
      throw new Error("OAuth state mismatch.");
    }

    const params = new URLSearchParams();
    params.set("grant_type", "authorization_code");
    params.set("code", code);
    params.set("client_id", pending.config.clientId);
    params.set("redirect_uri", pending.config.redirectURI);
    params.set("code_verifier", pending.codeVerifier);

    const res = await fetch(pending.config.tokenURL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: params.toString()
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Token exchange failed (${res.status}): ${text.slice(0, 300)}`);
    }
    const data = await res.json();
    const accessToken = data.access_token || "";
    if (!accessToken) {
      throw new Error("No access_token returned from token endpoint.");
    }

    this.saveAuth({
      provider: pending.provider,
      method: "oauth_token",
      secret: accessToken,
      account: ""
    });

    if (data.refresh_token) {
      this.upsertSecret(pending.provider, "oauth_refresh_token", data.refresh_token);
    }

    Services.prefs.clearUserPref(OAUTH_PENDING_PREF);

    return {
      provider: pending.provider,
      expiresIn: data.expires_in || null,
      scope: data.scope || "",
      tokenType: data.token_type || "Bearer"
    };
  }

  parseOAuthInput(codeOrRedirectURL) {
    const input = String(codeOrRedirectURL || "").trim();
    if (!input) {
      return { code: "", state: "" };
    }

    if (input.startsWith("http://") || input.startsWith("https://")) {
      const url = new URL(input);
      return {
        code: url.searchParams.get("code") || "",
        state: url.searchParams.get("state") || ""
      };
    }

    return {
      code: input,
      state: ""
    };
  }

  openExternalURL(url) {
    if (globalThis.Zotero && typeof Zotero.launchURL === "function") {
      Zotero.launchURL(url);
      return;
    }
    const win = Services.wm.getMostRecentWindow("navigator:browser");
    if (win && typeof win.open === "function") {
      win.open(url);
      return;
    }
    throw new Error("Unable to open browser for OAuth.");
  }

  randomHex(bytes) {
    const arr = new Uint8Array(bytes);
    crypto.getRandomValues(arr);
    return Array.from(arr, b => b.toString(16).padStart(2, "0")).join("");
  }

  async sha256Base64URL(value) {
    const encoder = new TextEncoder();
    const data = encoder.encode(value);
    const hashBuffer = await crypto.subtle.digest("SHA-256", data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    const binary = hashArray.map(b => String.fromCharCode(b)).join("");
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }

  safeParseJSON(raw, fallback) {
    try {
      return JSON.parse(raw);
    } catch (_err) {
      return fallback;
    }
  }

  listCategories(win) {
    const libraryID = this.getCurrentLibraryID(win);
    const collectionNames = [];
    const tagNames = [];

    try {
      const collections = Zotero.Collections.getByLibrary(libraryID) || [];
      for (const c of collections) {
        collectionNames.push(c.name);
      }
    } catch (_err) {
      // ignore
    }

    try {
      const tags = Zotero.Tags.getAll(libraryID) || [];
      for (const t of tags) {
        if (t.tag) {
          tagNames.push(t.tag);
        }
      }
    } catch (_err) {
      // ignore
    }

    return {
      libraryID,
      collections: collectionNames.sort((a, b) => a.localeCompare(b)),
      tags: tagNames.sort((a, b) => a.localeCompare(b))
    };
  }

  async classifySelected(win, options) {
    if (!options.byYear && !options.byJournal && !options.byDirection) {
      win.alert("Please enable at least one classification mode.");
      return { changed: 0, newDirections: [], aiAttempts: 0, aiSuccesses: 0, aiFallbacks: 0 };
    }

    const items = win.ZoteroPane.getSelectedItems() || [];
    if (!items.length) {
      win.alert("No selected items.");
      return { changed: 0, newDirections: [], aiAttempts: 0, aiSuccesses: 0, aiFallbacks: 0 };
    }

    const categories = this.listCategories(win);
    const existingDirections = this.extractDirections(categories);

    const meta = this.getAuthMeta();
    const secret = this.getSecret(meta.provider, meta.method);
    const newDirections = new Set();
    let changed = 0;
    const aiStats = {
      attempts: 0,
      successes: 0,
      fallbacks: 0
    };

    for (const item of items) {
      if (!item || !item.isRegularItem || !item.isRegularItem()) {
        continue;
      }

      let touched = false;

      if (options.byYear) {
        const year = this.extractYear(item.getField("date"));
        if (year) {
          item.addTag(`Year/${year}`);
          touched = true;
        }
      }

      if (options.byJournal) {
        const journal = this.extractJournal(item);
        if (journal) {
          item.addTag(`Journal/${journal}`);
          touched = true;
        }
      }

      if (options.byDirection) {
        const directionResult = await this.classifyDirection(item, {
          meta,
          secret,
          existingDirections,
          aiStats
        });
        const direction = directionResult.direction;
        if (direction) {
          if (existingDirections.has(direction)) {
            item.addTag(`Direction/${direction}`);
            touched = true;
          } else {
            newDirections.add(direction);
          }
        }
      }

      if (touched) {
        await item.saveTx();
        changed += 1;
      }
    }

    if (options.byDirection && options.allowCreateDirection && newDirections.size > 0) {
      const confirmed = win.confirm(
        `Detected new research directions:\n- ${Array.from(newDirections).join("\n- ")}\n\nCreate these new direction tags and apply to selected items?`
      );

      if (confirmed) {
        for (const item of items) {
          if (!item || !item.isRegularItem || !item.isRegularItem()) {
            continue;
          }
          const direction = await this.classifyDirection(item, {
            meta,
            secret,
            existingDirections,
            aiStats
          });
          if (direction.direction && newDirections.has(direction.direction)) {
            item.addTag(`Direction/${direction.direction}`);
            await item.saveTx();
            changed += 1;
          }
        }
      }
    }

    return {
      changed,
      newDirections: Array.from(newDirections),
      aiAttempts: aiStats.attempts,
      aiSuccesses: aiStats.successes,
      aiFallbacks: aiStats.fallbacks
    };
  }

  extractDirections(categories) {
    const set = new Set();

    for (const c of categories.collections) {
      if (!c) {
        continue;
      }
      set.add(c.trim());
      if (c.startsWith("Direction/")) {
        set.add(c.replace(/^Direction\//, "").trim());
      }
    }

    for (const t of categories.tags) {
      if (!t) {
        continue;
      }
      if (t.startsWith("Direction/")) {
        set.add(t.replace(/^Direction\//, "").trim());
      }
    }

    return set;
  }

  extractYear(dateString) {
    if (!dateString) {
      return "";
    }
    const m = String(dateString).match(/(19|20)\d{2}/);
    return m ? m[0] : "";
  }

  extractJournal(item) {
    const keys = ["publicationTitle", "proceedingsTitle", "journalAbbreviation", "seriesTitle"];
    for (const key of keys) {
      const value = item.getField(key);
      if (value && String(value).trim()) {
        return this.cleanLabel(value);
      }
    }
    return "";
  }

  cleanLabel(text) {
    return String(text).replace(/\s+/g, " ").trim();
  }

  getCurrentLibraryID(win) {
    try {
      return win.ZoteroPane.getSelectedLibraryID();
    } catch (_err) {
      return Zotero.Libraries.userLibraryID;
    }
  }

  async classifyDirection(item, { meta, secret, existingDirections, aiStats }) {
    const title = item.getField("title") || "";
    const abstractText = item.getField("abstractNote") || "";
    const fullText = `${title}\n${abstractText}`.trim();

    if (!fullText) {
      return { direction: "", source: "none" };
    }

    const aiDirection = await this.classifyDirectionByAI(fullText, meta, secret, Array.from(existingDirections));
    if (aiStats) {
      aiStats.attempts += 1;
    }
    if (aiDirection) {
      if (aiStats) {
        aiStats.successes += 1;
      }
      return { direction: this.cleanLabel(aiDirection), source: "ai" };
    }
    if (aiStats) {
      aiStats.fallbacks += 1;
    }
    return {
      direction: this.classifyDirectionByRules(fullText, Array.from(existingDirections)),
      source: "rules"
    };
  }

  async classifyDirectionByAI(text, meta, secret, existingDirections) {
    if (!meta || !meta.provider || meta.method === "gui") {
      return "";
    }
    if (!secret) {
      return "";
    }

    const prompt = [
      "Classify the following paper into ONE concise research direction.",
      "If possible, prefer one from Existing Directions.",
      `Existing Directions: ${existingDirections.join(", ") || "(none)"}`,
      "Return only the direction name.",
      "Paper:",
      text.slice(0, 4000)
    ].join("\n");

    try {
      if (meta.provider === "claude") {
        return await this.callClaude(prompt, secret);
      }
      if (meta.provider === "codex") {
        return await this.callOpenAI(prompt, secret);
      }
      if (meta.provider === "gemini") {
        return await this.callGemini(prompt, secret);
      }
    } catch (_err) {
      return "";
    }

    return "";
  }

  async callClaude(prompt, apiKey) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01"
      },
      body: JSON.stringify({
        model: "claude-3-5-haiku-latest",
        max_tokens: 64,
        messages: [{ role: "user", content: prompt }]
      })
    });
    if (!res.ok) {
      return "";
    }
    const data = await res.json();
    return data?.content?.[0]?.text?.trim() || "";
  }

  async callOpenAI(prompt, token) {
    const res = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        model: "gpt-4.1-mini",
        input: prompt,
        max_output_tokens: 64
      })
    });
    if (!res.ok) {
      return "";
    }
    const data = await res.json();
    return this.extractOpenAIText(data).trim();
  }

  extractOpenAIText(data) {
    if (typeof data?.output_text === "string") {
      return data.output_text;
    }
    const chunks = [];
    const output = data?.output || [];
    for (const item of output) {
      const content = item?.content || [];
      for (const c of content) {
        if (typeof c?.text === "string") {
          chunks.push(c.text);
        }
      }
    }
    return chunks.join("\n");
  }

  async callGemini(prompt, apiKey) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(
      apiKey
    )}`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json"
      },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [{ text: prompt }]
          }
        ],
        generationConfig: {
          maxOutputTokens: 64,
          temperature: 0.1
        }
      })
    });

    if (!res.ok) {
      return "";
    }
    const data = await res.json();
    return (
      data?.candidates?.[0]?.content?.parts
        ?.map(p => p.text || "")
        .join("\n")
        .trim() || ""
    );
  }

  classifyDirectionByRules(text, existingDirections) {
    const lower = text.toLowerCase();

    const dictionary = [
      ["Large Language Models", ["llm", "language model", "transformer", "prompt", "rag", "agent"]],
      ["Machine Learning", ["machine learning", "deep learning", "neural", "classification", "regression"]],
      ["Cybersecurity", ["security", "vulnerability", "malware", "exploit", "forensics", "勒索", "漏洞"]],
      ["Computer Vision", ["image", "vision", "object detection", "segmentation", "视觉"]],
      ["Networks", ["network", "routing", "tcp", "wireless", "5g", "通信"]],
      ["Systems", ["operating system", "database", "distributed", "storage", "云"]]
    ];

    for (const [direction, words] of dictionary) {
      if (words.some(w => lower.includes(w))) {
        return this.matchExisting(direction, existingDirections);
      }
    }

    return this.matchExisting("General", existingDirections);
  }

  matchExisting(candidate, existingDirections) {
    const normalized = this.normalize(candidate);
    for (const dir of existingDirections) {
      if (this.normalize(dir) === normalized) {
        return dir;
      }
    }
    return candidate;
  }

  normalize(text) {
    return String(text).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "");
  }

  async testAuth() {
    const meta = this.getAuthMeta();
    const secret = this.getSecret(meta.provider, meta.method);
    if (meta.method === "gui") {
      return {
        ok: true,
        message: "GUI mode does not require secret validation."
      };
    }
    if (!secret) {
      return {
        ok: false,
        message: "No secret found for current provider/method."
      };
    }

    try {
      const direction = await this.classifyDirectionByAI(
        "Title: Example Paper about machine learning for network security",
        meta,
        secret,
        ["Machine Learning", "Cybersecurity", "Networks"]
      );
      if (direction) {
        return {
          ok: true,
          message: `Auth OK. Sample classification: ${direction}`
        };
      }
      return {
        ok: false,
        message: "Provider reachable, but no response text was parsed."
      };
    } catch (err) {
      return {
        ok: false,
        message: `Auth check failed: ${err}`
      };
    }
  }

  async listAllTags(win) {
    const libraryID = this.getCurrentLibraryID(win);
    const tagSet = new Set();

    try {
      const tags = await Promise.resolve(Zotero.Tags.getAll(libraryID));
      for (const t of tags || []) {
        if (t && t.tag) {
          tagSet.add(String(t.tag));
        }
      }
    } catch (_err) {
      // fallback below
    }

    if (tagSet.size === 0) {
      const itemIDs = await this.searchItemsByLibrary(libraryID);
      const items = await Zotero.Items.getAsync(itemIDs);
      for (const item of items) {
        if (!item || !item.getTags) {
          continue;
        }
        for (const t of item.getTags() || []) {
          if (t && t.tag) {
            tagSet.add(String(t.tag));
          }
        }
      }
    }

    return Array.from(tagSet).sort((a, b) => a.localeCompare(b));
  }

  async deleteTags(win, tags, removeAll) {
    const libraryID = this.getCurrentLibraryID(win);
    const targets = removeAll ? await this.listAllTags(win) : (tags || []).filter(Boolean);
    if (!targets.length) {
      return { deletedTagCount: 0, touchedItemCount: 0 };
    }

    const targetSet = new Set(targets);
    const itemIDs = await this.searchItemsByLibrary(libraryID);
    const items = await Zotero.Items.getAsync(itemIDs);
    let touchedItemCount = 0;

    for (const item of items) {
      if (!item || !item.isRegularItem || !item.isRegularItem()) {
        continue;
      }
      const before = (item.getTags() || []).length;
      for (const tagName of targets) {
        item.removeTag(tagName);
      }
      const after = (item.getTags() || []).length;
      if (before !== after) {
        await item.saveTx();
        touchedItemCount += 1;
      }
    }

    const remain = new Set(await this.listAllTags(win));
    const deletedTagCount = Array.from(targetSet).filter(t => !remain.has(t)).length;
    return { deletedTagCount, touchedItemCount };
  }

  async searchItemsByLibrary(libraryID) {
    const search = new Zotero.Search();
    search.libraryID = libraryID;
    search.addCondition("noChildren", "true");
    return await search.search();
  }
}
