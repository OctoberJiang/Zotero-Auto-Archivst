/* global ChromeUtils */

var { Services } = ChromeUtils.import("resource://gre/modules/Services.jsm");

var ZAAControlDialog = {
  plugin: null,
  promptSvc: Services.prompt,

  init() {
    this.plugin = window.arguments?.[0]?.plugin || this.findPluginFromMainWindow();
    if (!this.plugin) {
      this.log("Plugin instance not found. Close and reopen from Tools menu.");
      return;
    }

    this.bindEvents();
    this.loadAuthMeta();
    this.loadOAuthConfig();
    this.loadClassifyOptions();
    this.refreshCategories();
    this.refreshTagManager();
    this.toggleSecretBox();
    this.log("Control panel initialized.");
  },

  findPluginFromMainWindow() {
    const win = Services.wm.getMostRecentWindow("navigator:browser");
    if (!win || !win.Zotero || !win.Zotero.ZAAPlugin) {
      return null;
    }
    return win.Zotero.ZAAPlugin;
  },

  bindEvents() {
    document.getElementById("providerList").addEventListener("command", () => {
      this.loadOAuthConfig();
      this.toggleSecretBox();
    });
    document.getElementById("methodList").addEventListener("command", () => this.toggleSecretBox());

    document.getElementById("saveAuthBtn").addEventListener("command", () => this.saveAuth());
    document.getElementById("clearAuthBtn").addEventListener("command", () => this.clearAuth());
    document.getElementById("testAuthBtn").addEventListener("command", () => this.testAuth());

    document.getElementById("saveOAuthCfgBtn").addEventListener("command", () => this.saveOAuthConfig());
    document.getElementById("startOAuthBtn").addEventListener("command", () => this.startOAuth());
    document.getElementById("exchangeOAuthBtn").addEventListener("command", () => this.exchangeOAuth());

    document.getElementById("refreshCatsBtn").addEventListener("command", () => this.refreshCategories());
    document.getElementById("classifyBtn").addEventListener("command", () => this.classifySelected());

    document.getElementById("refreshTagsBtn").addEventListener("command", () => this.refreshTagManager());
    document.getElementById("deleteSelectedTagsBtn").addEventListener("command", () => this.deleteSelectedTags());
    document.getElementById("deleteAllTagsBtn").addEventListener("command", () => this.deleteAllTags());

    for (const id of ["yearMode", "journalMode", "directionMode", "createDirectionMode"]) {
      document.getElementById(id).addEventListener("command", () => this.saveClassifyOptions());
    }

    document.getElementById("closeBtn").addEventListener("command", () => window.close());
  },

  getProvider() {
    return document.getElementById("providerList").value;
  },

  loadAuthMeta() {
    const meta = this.plugin.getAuthMeta();
    document.getElementById("providerList").value = meta.provider || "claude";
    document.getElementById("methodList").value = meta.method || "api_key";
    document.getElementById("accountBox").value = meta.account || "";
  },

  toggleSecretBox() {
    const method = document.getElementById("methodList").value;
    const secretBox = document.getElementById("secretBox");
    if (method === "gui") {
      secretBox.value = "";
      secretBox.disabled = true;
      secretBox.placeholder = "GUI mode: secret not required";
      return;
    }
    if (method === "oauth_token") {
      secretBox.disabled = false;
      secretBox.placeholder = "Optional: or use OAuth flow below";
      return;
    }
    secretBox.disabled = false;
    secretBox.placeholder = "";
  },

  saveAuth() {
    try {
      const provider = document.getElementById("providerList").value;
      const method = document.getElementById("methodList").value;
      const account = document.getElementById("accountBox").value;
      const secret = document.getElementById("secretBox").value;

      this.plugin.saveAuth({ provider, method, account, secret });
      this.log(`Auth saved: provider=${provider}, method=${method}`);
      this.showAlert("Authentication saved securely.");
    } catch (err) {
      this.log(`Save auth failed: ${err}`);
      this.showAlert(`Save failed: ${err}`);
    }
  },

  clearAuth() {
    const provider = document.getElementById("providerList").value;
    const method = document.getElementById("methodList").value;

    this.plugin.clearAuth(provider, method);
    document.getElementById("secretBox").value = "";
    this.log(`Auth cleared: provider=${provider}, method=${method}`);
    this.showAlert("Authentication cleared.");
  },

  async testAuth() {
    this.log("Testing authentication...");
    const result = await this.plugin.testAuth();
    this.log(result.message);
    this.showAlert(result.message);
  },

  loadOAuthConfig() {
    const provider = this.getProvider();
    const cfg = this.plugin.getOAuthConfig(provider);
    document.getElementById("oauthClientIdBox").value = cfg.clientId || "";
    document.getElementById("oauthScopeBox").value = cfg.scope || "";
    document.getElementById("oauthAuthURLBox").value = cfg.authURL || "";
    document.getElementById("oauthTokenURLBox").value = cfg.tokenURL || "";
    document.getElementById("oauthRedirectURIBox").value = cfg.redirectURI || "";
  },

  saveOAuthConfig() {
    const provider = this.getProvider();
    const cfg = {
      clientId: document.getElementById("oauthClientIdBox").value,
      scope: document.getElementById("oauthScopeBox").value,
      authURL: document.getElementById("oauthAuthURLBox").value,
      tokenURL: document.getElementById("oauthTokenURLBox").value,
      redirectURI: document.getElementById("oauthRedirectURIBox").value
    };
    this.plugin.saveOAuthConfig(provider, cfg);
    this.log(`OAuth config saved for provider=${provider}`);
    this.showAlert("OAuth config saved.");
  },

  async startOAuth() {
    try {
      const provider = this.getProvider();
      const cfg = {
        clientId: document.getElementById("oauthClientIdBox").value,
        scope: document.getElementById("oauthScopeBox").value,
        authURL: document.getElementById("oauthAuthURLBox").value,
        tokenURL: document.getElementById("oauthTokenURLBox").value,
        redirectURI: document.getElementById("oauthRedirectURIBox").value
      };
      this.plugin.saveOAuthConfig(provider, cfg);
      const result = await this.plugin.startOAuth(provider, cfg);
      this.log(`OAuth started. state=${result.state}`);
      this.showAlert("OAuth page opened in browser. After authorization, paste the returned full redirect URL or code into 'Code or Redirect URL'.");
    } catch (err) {
      this.log(`Start OAuth failed: ${err}`);
      this.showAlert(`Start OAuth failed: ${err}`);
    }
  },

  async exchangeOAuth() {
    try {
      const input = document.getElementById("oauthCodeBox").value;
      const result = await this.plugin.completeOAuth(input);
      document.getElementById("methodList").value = "oauth_token";
      this.toggleSecretBox();
      this.log(`OAuth exchange success. provider=${result.provider}, tokenType=${result.tokenType}`);
      this.showAlert("OAuth completed and token saved. You can now test auth or run direction classification.");
    } catch (err) {
      this.log(`Exchange OAuth failed: ${err}`);
      this.showAlert(`Exchange OAuth failed: ${err}`);
    }
  },

  loadClassifyOptions() {
    const options = this.plugin.getClassifyOptions();
    document.getElementById("yearMode").checked = options.byYear;
    document.getElementById("journalMode").checked = options.byJournal;
    document.getElementById("directionMode").checked = options.byDirection;
    document.getElementById("createDirectionMode").checked = options.allowCreateDirection;
  },

  getClassifyOptionsFromUI() {
    return {
      byYear: document.getElementById("yearMode").checked,
      byJournal: document.getElementById("journalMode").checked,
      byDirection: document.getElementById("directionMode").checked,
      allowCreateDirection: document.getElementById("createDirectionMode").checked
    };
  },

  saveClassifyOptions() {
    const options = this.getClassifyOptionsFromUI();
    this.plugin.saveClassifyOptions(options);
    this.log(`Classification options saved: ${JSON.stringify(options)}`);
  },

  refreshCategories() {
    const win = Services.wm.getMostRecentWindow("navigator:browser");
    const categories = this.plugin.listCategories(win);

    const list = document.getElementById("categoryList");
    while (list.firstChild) {
      list.removeChild(list.firstChild);
    }

    const rows = [];
    rows.push(`[Library ${categories.libraryID}]`);
    rows.push("Collections:");
    if (categories.collections.length) {
      rows.push(...categories.collections.map(c => `  - ${c}`));
    } else {
      rows.push("  - (none)");
    }
    rows.push("Tags:");
    if (categories.tags.length) {
      rows.push(...categories.tags.slice(0, 200).map(t => `  - ${t}`));
      if (categories.tags.length > 200) {
        rows.push(`  - ... ${categories.tags.length - 200} more`);
      }
    } else {
      rows.push("  - (none)");
    }

    for (const line of rows) {
      const item = document.createXULElement("richlistitem");
      const label = document.createXULElement("label");
      label.setAttribute("value", line);
      label.setAttribute("crop", "end");
      item.appendChild(label);
      list.appendChild(item);
    }

    this.log(`Category list refreshed. collections=${categories.collections.length}, tags=${categories.tags.length}`);
  },

  async classifySelected() {
    const win = Services.wm.getMostRecentWindow("navigator:browser");
    const options = this.getClassifyOptionsFromUI();
    this.plugin.saveClassifyOptions(options);

    this.log(`Classifying selected items: ${JSON.stringify(options)}`);
    const result = await this.plugin.classifySelected(win, options);
    this.log(
      `Classification done. changed=${result.changed}, newDirections=${result.newDirections.join(", ") || "none"}, ai=${result.aiSuccesses}/${result.aiAttempts}, fallback=${result.aiFallbacks}`
    );
    alert(
      `Classification done.\nChanged items: ${result.changed}\nNew directions: ${result.newDirections.join(", ") || "none"}\nAI used: ${result.aiSuccesses}/${result.aiAttempts}\nFallback: ${result.aiFallbacks}`
    );
    this.refreshCategories();
    this.refreshTagManager();
  },

  async refreshTagManager() {
    const win = Services.wm.getMostRecentWindow("navigator:browser");
    const tags = await this.plugin.listAllTags(win);
    const list = document.getElementById("tagList");

    while (list.firstChild) {
      list.removeChild(list.firstChild);
    }

    for (const tagName of tags) {
      const item = document.createXULElement("richlistitem");
      item.setAttribute("tag-name", tagName);

      const row = document.createXULElement("hbox");
      row.setAttribute("align", "center");
      row.setAttribute("flex", "1");

      const cb = document.createXULElement("checkbox");
      cb.setAttribute("class", "tagCheckbox");
      cb.setAttribute("label", tagName);

      row.appendChild(cb);
      item.appendChild(row);
      list.appendChild(item);
    }

    this.log(`Tag list refreshed. total=${tags.length}`);
  },

  getSelectedTags() {
    const list = document.getElementById("tagList");
    const selected = [];
    for (const item of list.children) {
      const boxes = item.getElementsByTagName("checkbox");
      const cb = boxes && boxes.length ? boxes[0] : null;
      if (cb && cb.checked) {
        selected.push(item.getAttribute("tag-name"));
      }
    }
    return selected;
  },

  async deleteSelectedTags() {
    const selected = this.getSelectedTags();
    if (!selected.length) {
      this.showAlert("No tags selected.");
      return;
    }
    const confirmed = this.showConfirm(`Delete ${selected.length} selected tag(s)?`);
    if (!confirmed) {
      return;
    }
    try {
      const win = Services.wm.getMostRecentWindow("navigator:browser");
      const result = await this.plugin.deleteTags(win, selected, false);
      this.log(`Deleted selected tags. removed=${result.deletedTagCount}, touchedItems=${result.touchedItemCount}`);
      this.showAlert(`Deleted tags: ${result.deletedTagCount}`);
      this.refreshCategories();
      this.refreshTagManager();
    } catch (err) {
      this.log(`Delete selected tags failed: ${err}`);
      this.showAlert(`Delete selected tags failed: ${err}`);
    }
  },

  async deleteAllTags() {
    const confirmed = this.showConfirm("Delete ALL tags in current library? This cannot be undone.");
    if (!confirmed) {
      return;
    }
    try {
      const win = Services.wm.getMostRecentWindow("navigator:browser");
      const result = await this.plugin.deleteTags(win, [], true);
      this.log(`Deleted all tags. removed=${result.deletedTagCount}, touchedItems=${result.touchedItemCount}`);
      this.showAlert(`Deleted all tags. Removed: ${result.deletedTagCount}`);
      this.refreshCategories();
      this.refreshTagManager();
    } catch (err) {
      this.log(`Delete all tags failed: ${err}`);
      this.showAlert(`Delete all tags failed: ${err}`);
    }
  },

  showAlert(message) {
    this.promptSvc.alert(window, "Zotero Auto Archivst", String(message));
  },

  showConfirm(message) {
    return this.promptSvc.confirm(window, "Zotero Auto Archivst", String(message));
  },

  log(message) {
    const box = document.getElementById("logBox");
    if (!box) {
      return;
    }
    const now = new Date().toLocaleTimeString();
    box.value = `${box.value}[${now}] ${message}\n`;
    box.scrollTop = box.scrollHeight;
  }
};
