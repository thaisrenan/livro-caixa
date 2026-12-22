// Cofre do Livro-Caixa: chave guardada no aparelho (protegida pelo PIN), dados criptografados
// com AES-GCM antes de ir para o Supabase, fila local para funcionar sem internet.
(function () {
  const cfg = window.LC_CONFIG || {};
  const enc = new TextEncoder(), dec = new TextDecoder();
  const $ = (id) => document.getElementById(id);

  // ---------- utilidades ----------
  function b64(buf) {
    const u = new Uint8Array(buf); let s = "";
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(s);
  }
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const toUrl = (s) => s.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const fromUrl = (s) => { s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; return s; };
  const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const sha = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
  const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
  const LS = {
    get(k) { try { return JSON.parse(localStorage.getItem("lc:" + k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem("lc:" + k, JSON.stringify(v)); } catch (e) {} },
    del(k) { try { localStorage.removeItem("lc:" + k); } catch (e) {} },
  };
  const validSecret = (s) => /^[A-Za-z0-9_-]{43}$/.test(s || "");
  // aceita o link completo, só a chave, ou a chave com espaços e quebras de linha
  function extractSecret(text) {
    const t = String(text || "").trim();
    const m = t.match(/chave=([A-Za-z0-9_-]{43})/);
    if (m) return m[1];
    const c = t.replace(/\s+/g, "");
    return validSecret(c) ? c : null;
  }

  // ---------- PIN ----------
  async function pinKey(pin, salt) {
    const base = await crypto.subtle.importKey("raw", enc.encode(pin), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: 250000, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }
  async function wrapSecret(secret, pin) {
    const salt = rand(16), iv = rand(12);
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await pinKey(pin, salt), enc.encode(secret));
    LS.set("wrapped", { salt: b64(salt), iv: b64(iv), ct: b64(ct) });
  }
  async function unwrapSecret(pin) {
    const w = LS.get("wrapped");
    if (!w) return null;
    try {
      const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(w.iv) }, await pinKey(pin, unb64(w.salt)), unb64(w.ct));
      return dec.decode(pt);
    } catch (e) { return null; }
  }

  // ---------- sessão e criptografia dos dados ----------
  async function openSession(secret) {
    const key = await crypto.subtle.importKey("raw", unb64(fromUrl(secret)), "AES-GCM", false, ["encrypt", "decrypt"]);
    return { secret, key, vault: await sha("lc-id:" + secret), token: await sha("lc-w:" + secret) };
  }
  async function seal(s, obj) {
    const iv = rand(12);
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, s.key, enc.encode(JSON.stringify(obj)));
    return { iv: b64(iv), data: b64(ct) };
  }
  async function unseal(s, row) {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(row.iv) }, s.key, unb64(row.data));
    return JSON.parse(dec.decode(pt));
  }

  // ---------- anotar gasto sem o PIN ----------
  // a tela de bloqueio só tem a chave pública deste aparelho: tranca o gasto, mas não abre nada.
  // a chave privada fica guardada com a chave do cofre, então só abre depois do PIN.
  const RSA = { name: "RSA-OAEP", hash: "SHA-256" };
  let qGen = null;
  async function quickSetup(s, methods, extra = {}) {
    LS.set("qmethods", methods); LS.set("qcats", extra.cats || []); LS.set("qpartner", extra.partner || "");
    if (LS.get("qpub") && LS.get("qpriv")) return;
    qGen = qGen || quickKeys(s); await qGen;
  }
  async function quickKeys(s) {
    const kp = await crypto.subtle.generateKey({ ...RSA, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) }, true, ["encrypt", "decrypt"]);
    LS.set("qpriv", await seal(s, await crypto.subtle.exportKey("jwk", kp.privateKey)));
    LS.set("qpub", await crypto.subtle.exportKey("jwk", kp.publicKey));
  }
  // cada gasto com uma chave AES nova; só essa chave é trancada com a chave pública (o gasto inteiro não cabe no RSA)
  async function quickAdd(entry) {
    const pub = await crypto.subtle.importKey("jwk", LS.get("qpub"), RSA, false, ["encrypt"]);
    const k = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"]), iv = rand(12);
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k, enc.encode(JSON.stringify(entry)));
    const ek = await crypto.subtle.encrypt({ name: "RSA-OAEP" }, pub, await crypto.subtle.exportKey("raw", k));
    LS.set("qinbox", [...(LS.get("qinbox") || []), "2." + b64(ek) + "." + b64(iv) + "." + b64(ct)]);
  }
  async function quickOpen(pk, c) {
    if (!c.startsWith("2.")) return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: "RSA-OAEP" }, pk, unb64(c))));
    const [, ek, iv, ct] = c.split(".");
    const k = await crypto.subtle.importKey("raw", await crypto.subtle.decrypt({ name: "RSA-OAEP" }, pk, unb64(ek)), "AES-GCM", false, ["decrypt"]);
    return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, k, unb64(ct))));
  }
  async function quickTake(s) {
    const box = LS.get("qinbox") || [], priv = LS.get("qpriv"); if (!box.length || !priv) return [];
    const pk = await crypto.subtle.importKey("jwk", await unseal(s, priv), RSA, false, ["decrypt"]), out = [];
    for (const c of box) { try { out.push({ c, ...(await quickOpen(pk, c)) }); } catch (e) {} }
    return out;
  }
  const quickDrop = (c) => LS.set("qinbox", (LS.get("qinbox") || []).filter((x) => x !== c));
  const quickBack = (c) => { const b = LS.get("qinbox") || []; if (!b.includes(c)) LS.set("qinbox", [c, ...b]); };
  // valor digitado como no app: 32 · 32,50 · 1.250,00
  const qAmount = (t) => { t = String(t || "").replace(/[R$\s]/g, ""); if (t.includes(",")) t = t.replace(/\./g, "").replace(",", "."); else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, ""); const v = Number(t); return Number.isFinite(v) && v > 0 ? Math.round(v * 100) : 0; };
  const qEsc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const qIso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  function quickForm() {
    const ms = LS.get("qmethods") || [["debito", "Débito ou PIX"]], n = (LS.get("qinbox") || []).length, cats = LS.get("qcats") || [], who = LS.get("qpartner") || "";
    const chips = (id, list, lbl) => `<div class="lk-qm" id="${id}" role="group" aria-label="${lbl}">${list.map(([k, t], i) => `<button type="button" data-qv="${qEsc(k)}" aria-pressed="${!i}">${qEsc(t)}</button>`).join("")}</div>`;
    return `<button type="button" class="lk-quick" id="lkQuick"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>Anotar gasto${n ? `<em>${n}</em>` : ""}</button>
      <form class="lk-qf" id="lkQF" hidden autocomplete="off">
        <span class="lk-qh">Anotar gasto</span>
        <label class="lk-qv"><span>R$</span><input id="lkQVal" inputmode="decimal" placeholder="0,00" aria-label="Valor"></label>
        <input id="lkQDesc" class="lk-qin" maxlength="40" placeholder="O que foi? Ex.: Padaria" aria-label="O que foi">
        <span class="lk-ql">Como pagou</span>
        <div class="lk-qm" id="lkQM" role="group" aria-label="Como pagou">${ms.map(([k, t, c], i) => `<button type="button" data-qm="${qEsc(k)}" data-cr="${c ? 1 : ""}" aria-pressed="${!i}">${qEsc(t)}</button>`).join("")}</div>
        <div class="lk-qinst" id="lkQInst" hidden><label class="lk-qn"><span>Em quantas vezes</span><input id="lkQN" class="lk-qin" inputmode="numeric" maxlength="2" placeholder="1" aria-label="Em quantas vezes"></label>
          ${chips("lkQMode", [["total", "Valor total"], ["parc", "Valor da parcela"]], "O valor é")}</div>
        ${cats.length ? `<span class="lk-ql">Categoria</span>${chips("lkQCat", [["", "Automática"], ...cats.map((c) => [c, c])], "Categoria")}` : ""}
        ${who ? `<span class="lk-ql">Dividir com ${qEsc(who)}</span>${chips("lkQSplit", [["0", "Não"], ["half", "Metade"], ["all", `Tudo de ${who}`], ["pct", "Outra %"]], "Dividir")}<label class="lk-qn" id="lkQPctRow" hidden><span>Parte de ${qEsc(who)} (%)</span><input id="lkQPct" class="lk-qin" inputmode="numeric" maxlength="3" placeholder="50" aria-label="Porcentagem"></label>` : ""}
        <span class="lk-ql">Data</span>
        <input type="date" id="lkQDate" class="lk-qin" value="${qIso(new Date())}" aria-label="Data">
        <p class="lock-msg" id="lkQMsg" role="alert"></p>
        <div class="lock-actions"><button type="button" class="btn" id="lkQNo">Cancelar</button><button type="submit" class="btn primary">Anotar</button></div>
        <p class="lock-safe">Fica trancado neste aparelho. Quando você entrar com o PIN, o app salva sozinho.</p>
      </form>`;
  }
  function wireQuick() {
    const f = $("lkQF"), pin = document.querySelector(".lk-pin"); if (!f || !pin) return;
    const show = (on) => { f.hidden = !on; pin.hidden = on; $("lkQuick").hidden = on; if (on) { f.reset(); $("lkQDate").value = qIso(new Date()); $("lkQMsg").textContent = ""; f.querySelectorAll(".lk-qm").forEach((g) => g.querySelectorAll("button").forEach((x, i) => x.setAttribute("aria-pressed", String(!i)))); if ($("lkQPctRow")) $("lkQPctRow").hidden = true; inst(); setTimeout(() => $("lkQVal").focus(), 50); } };
    $("lkQuick").onclick = () => show(true);
    $("lkQNo").onclick = () => show(false);
    const pick = (box, b) => box.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    const val = (id) => { const b = $(id) && $(id).querySelector('[aria-pressed="true"]'); return b ? b.dataset.qv : ""; };
    const inst = () => { const b = $("lkQM").querySelector('[aria-pressed="true"]'); $("lkQInst").hidden = !(b && b.dataset.cr); };
    $("lkQM").onclick = (e) => { const b = e.target.closest("[data-qm]"); if (b) { pick($("lkQM"), b); inst(); } };
    ["lkQMode", "lkQCat", "lkQSplit"].forEach((id) => { if ($(id)) $(id).onclick = (e) => { const b = e.target.closest("[data-qv]"); if (!b) return; pick($(id), b); if (id === "lkQSplit") $("lkQPctRow").hidden = b.dataset.qv !== "pct"; }; });
    inst();
    f.onsubmit = async (e) => {
      e.preventDefault();
      const v = qAmount($("lkQVal").value); if (!v) { $("lkQMsg").textContent = "Digite o valor."; $("lkQVal").focus(); return; }
      const m = $("lkQM").querySelector('[aria-pressed="true"]');
      const cr = m && m.dataset.cr, n = cr ? Math.max(1, Math.min(48, parseInt($("lkQN").value, 10) || 1)) : 1, sp = val("lkQSplit") || "0";
      const pc = sp === "pct" ? Math.max(1, Math.min(100, parseInt($("lkQPct").value, 10) || 0)) : 0;
      if (sp === "pct" && !parseInt($("lkQPct").value, 10)) { $("lkQMsg").textContent = "Digite a porcentagem."; $("lkQPct").focus(); return; }
      try { await quickAdd({ v, d: $("lkQDesc").value.trim().slice(0, 80), h: m ? m.dataset.qm : "debito", t: $("lkQDate").value || qIso(new Date()), cat: val("lkQCat"), n, im: n > 1 ? val("lkQMode") || "total" : "", s: sp, p: pc }); }
      catch (err) { $("lkQMsg").textContent = "Não consegui anotar. Tente de novo."; return; }
      show(false);
      const q = (LS.get("qinbox") || []).length;
      $("lkQuick").innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>Anotar gasto<em>${q}</em>`;
      $("pinMsg").textContent = ""; const sub = $("pinSub"); if (sub) { sub.textContent = `Anotado. ${q === 1 ? "1 gasto espera" : `${q} gastos esperam`} você entrar.`; sub.classList.add("ok"); }
    };
  }

  async function rpc(name, body) {
    const r = await fetch(String(cfg.url).replace(/\/$/, "") + "/rest/v1/rpc/" + name, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: cfg.anonKey, Authorization: "Bearer " + cfg.anonKey },
      body: JSON.stringify(body),
    });
    if (!r.ok) { const e = new Error("Servidor respondeu " + r.status); e.status = r.status; e.body = await r.text().catch(() => ""); throw e; }
    return r.json();
  }

  // ---------- nome + PIN: a chave fica no servidor, criptografada com o PIN ----------
  const normName = (n) => String(n || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase().replace(/\s+/g, ".");
  const validName = (n) => /^[a-z0-9._-]{3,30}$/.test(n);
  const concat = (a, b) => { const u = new Uint8Array(a.length + b.length); u.set(a); u.set(b, a.length); return u; };
  async function accountKeys(pin, saltB64) {
    const salt = unb64(saltB64);
    const base = await crypto.subtle.importKey("raw", enc.encode(pin), "PBKDF2", false, ["deriveBits", "deriveKey"]);
    const auth = hex(await crypto.subtle.deriveBits({ name: "PBKDF2", salt: concat(salt, enc.encode("auth")), iterations: 200000, hash: "SHA-256" }, base, 256));
    const wrapKey = await crypto.subtle.deriveKey({ name: "PBKDF2", salt: concat(salt, enc.encode("wrap")), iterations: 200000, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    return { auth, wrapKey };
  }
  async function registerAccount(s, name, pin) {
    const salt = b64(rand(16)), { auth, wrapKey } = await accountKeys(pin, salt), iv = rand(12);
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, wrapKey, enc.encode(s.secret));
    await rpc("lc_account_set", { p_name: name, p_vault: s.vault, p_token: s.token, p_salt: salt, p_pin_hash: auth, p_wrapped: JSON.stringify({ iv: b64(iv), ct: b64(ct) }) });
    LS.set("account", name);
  }
  async function loginAccount(name, pin) {
    const salt = await rpc("lc_account_salt", { p_name: name });
    if (!salt) return { error: "unknown" };
    const { auth, wrapKey } = await accountKeys(pin, salt);
    const r = await rpc("lc_account_login", { p_name: name, p_pin_hash: auth });
    if (r.error) return r;
    const w = JSON.parse(r.wrapped);
    return { secret: dec.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(w.iv) }, wrapKey, unb64(w.ct))) };
  }

  // ---------- armazenamento sincronizado ----------
  function makeStore(s, hooks) {
    let cache = LS.get("cache") || {};     // doc -> {iv, data, deleted, ts} como está no servidor
    let pending = LS.get("pending") || {}; // doc -> {iv, data, deleted} ainda não enviado
    let since = LS.get("since") || null;
    const months = {}; let settings = {};
    const emit = () => { hooks.onData({ ...months }); hooks.onSettings({ ...settings }); };

    async function apply(doc, row) {
      if (row.deleted || !row.data) { if (doc === "settings") settings = {}; else delete months[doc]; return; }
      try {
        const v = await unseal(s, row);
        if (doc === "settings") settings = v || {};
        else if (Array.isArray(v.items) && v.items.length) months[doc] = v.items;
        else delete months[doc];
      } catch (e) { /* documento de outra chave ou corrompido: ignora */ }
    }

    let running = null, again = false;
    function sync() {
      if (running) { again = true; return running; }
      running = (async () => {
        hooks.onStatus("syncing");
        try {
          for (const doc of Object.keys(pending)) {
            const r = pending[doc];
            const ts = await rpc("lc_put", { p_vault: s.vault, p_token: s.token, p_doc: doc, p_iv: r.iv || null, p_data: r.data || null, p_deleted: !!r.deleted });
            cache[doc] = { iv: r.iv || null, data: r.data || null, deleted: !!r.deleted, ts };
            if (pending[doc] === r) delete pending[doc];
          }
          LS.set("pending", pending); LS.set("cache", cache);
          const rows = await rpc("lc_get", { p_vault: s.vault, p_since: since });
          let changed = false;
          for (const row of rows) {
            cache[row.doc_id] = { iv: row.iv, data: row.data, deleted: row.deleted, ts: row.updated_at };
            if (!pending[row.doc_id]) { await apply(row.doc_id, row); changed = true; }
            if (!since || row.updated_at > since) since = row.updated_at;
          }
          LS.set("cache", cache); LS.set("since", since);
          if (changed) emit();
          hooks.onStatus(Object.keys(pending).length ? "pending" : "ok");
        } catch (e) {
          hooks.onStatus(navigator.onLine === false || e instanceof TypeError ? "offline" : "error", e);
        } finally {
          running = null;
          if (again) { again = false; sync(); }
        }
      })();
      return running;
    }

    async function put(doc, obj, remove) {
      pending[doc] = remove ? { deleted: true } : await seal(s, obj);
      LS.set("pending", pending);
      hooks.onStatus("pending");
      sync();
    }

    return {
      kind: "vault",
      async start() {
        for (const [d, r] of Object.entries(cache)) await apply(d, r);
        for (const [d, r] of Object.entries(pending)) await apply(d, r);
        emit();
        sync();
        setInterval(() => { if (document.visibilityState === "visible") sync(); }, 20000);
        addEventListener("online", () => sync());
        document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") sync(); });
      },
      putMonth(ym, items) {
        if (items.length) months[ym] = items; else delete months[ym];
        hooks.onData({ ...months });
        return put(ym, { items, updatedAt: Date.now() }, !items.length);
      },
      putSettings(v) {
        settings = v || {};
        hooks.onSettings({ ...settings });
        return put("settings", settings);
      },
      async importAll(data) {
        const ms = data && data.months && typeof data.months === "object" ? data.months : null;
        if (!ms) throw new Error("formato");
        for (const [ym, items] of Object.entries(ms)) if (/^\d{4}-\d{2}$/.test(ym) && Array.isArray(items)) await this.putMonth(ym, items);
        if (data.settings && typeof data.settings === "object") await this.putSettings({ ...settings, ...data.settings });
        return Object.keys(ms).length;
      },
      exportAll() { return { app: "livro-caixa", version: 1, exportedAt: new Date().toISOString(), months: { ...months }, settings: { ...settings } }; },
      sync,
      pendingCount: () => Object.keys(pending).length,
    };
  }

  // ---------- telas de bloqueio e configuração ----------
  const lock = () => $("lock");
  function screen(html) { lock().hidden = false; document.documentElement.classList.add("locked"); $("lockBody").innerHTML = html; }
  function closeLock() { lock().hidden = true; document.documentElement.classList.remove("locked"); $("lockBody").innerHTML = ""; }

  // teclado numérico; resolve com o PIN digitado
  function askPin({ title, sub, links = [], quick = false }) {
    return new Promise((resolve) => {
      let pin = "";
      const h = new Date().getHours(), acc = LS.get("account") || "";
      const hello = (h < 5 || h >= 18 ? "Boa noite" : h < 12 ? "Bom dia" : "Boa tarde") + (acc ? ", " + acc.charAt(0).toUpperCase() + acc.slice(1).replace(/[._-].*$/, "") : "");
      const now = new Date(), dt = now.toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" });
      const wd = now.toLocaleDateString("pt-BR", { weekday: "long" }), dm = now.toLocaleDateString("pt-BR", { day: "numeric", month: "long" });
      screen(`<div class="lk-info"><span class="lk-t">Finance</span><div class="lk-clk"><span class="lk-clock" id="lkClock">${now.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}</span><span class="lk-d" aria-label="${dt}"><strong>${hello.replace(/[<>&"]/g, "")}</strong>${wd.charAt(0).toUpperCase() + wd.slice(1)}<br>${dm}</span></div></div>
        <div class="lk-pin"><h1 class="lock-title">${title}</h1><p class="lock-sub" id="pinSub">${sub && sub !== "Finance" ? sub : ""}</p>
        <div class="pin-dots" id="pinDots" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
        <p class="lock-msg" id="pinMsg" role="alert"></p>
        <div class="keypad" id="keypad">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button type="button" data-k="${n}">${n}</button>`).join("")}<span></span><button type="button" data-k="0">0</button><button type="button" data-k="del" aria-label="Apagar">⌫</button></div>
        <input id="pinInput" class="pin-input" inputmode="numeric" autocomplete="off" maxlength="4" aria-label="PIN de 4 dígitos">
        <div class="lock-links">${links.map((l, i) => `<button type="button" class="lock-link" data-link="${i}">${l.label}</button>`).join("")}</div>
        <p class="lock-safe"><span class="kb-only">ou digite pelo teclado · </span>criptografado</p>${quick && LS.get("qpub") ? quickForm().split("\n")[0] : ""}</div>${quick && LS.get("qpub") ? quickForm().split("\n").slice(1).join("\n") : ""}`);
      if (quick && LS.get("qpub")) wireQuick();
      clearInterval(window.__lkT); window.__lkT = setInterval(() => { const c = $("lkClock"); if (c) c.textContent = new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }); else clearInterval(window.__lkT); }, 10000);
      const dots = () => $("pinDots") && $("pinDots").querySelectorAll("i").forEach((d, i) => d.classList.toggle("on", i < pin.length));
      const push = (k) => {
        if (k === "del") pin = pin.slice(0, -1);
        else if (pin.length < 4) pin += k;
        dots();
        if (pin.length === 4) { const p = pin; pin = ""; setTimeout(dots, 250); resolve({ pin: p, again: (msg) => { $("pinMsg").textContent = msg; $("pinDots").classList.add("shake"); setTimeout(() => $("pinDots") && $("pinDots").classList.remove("shake"), 400); return askPinAgain(); } }); }
      };
      // permite reutilizar a mesma tela depois de um PIN errado
      const askPinAgain = () => new Promise((res) => { resolve = res; });
      $("keypad").addEventListener("click", (e) => { const b = e.target.closest("[data-k]"); if (b) push(b.dataset.k); });
      $("pinInput").addEventListener("input", (e) => { const v = e.target.value.replace(/\D/g, ""); e.target.value = ""; for (const c of v) push(c); });
      document.onkeydown = (e) => { if (lock().hidden || ($("lkQF") && !$("lkQF").hidden)) return; if (/^\d$/.test(e.key)) push(e.key); if (e.key === "Backspace") push("del"); };
      $("lockBody").querySelectorAll("[data-link]").forEach((b) => b.addEventListener("click", () => links[+b.dataset.link].run()));
    });
  }

  async function choosePin(title) {
    let first = await askPin({ title, sub: "Escolha 4 números. Você vai usar para abrir o app neste aparelho." });
    while (true) {
      const second = await askPin({ title: "Confirme o PIN", sub: "Digite os mesmos 4 números de novo." });
      if (second.pin === first.pin) return first.pin;
      first = await askPin({ title, sub: "Os PINs não bateram. Escolha de novo." });
    }
  }

  // resolve com a chave, ou null se a pessoa voltar
  function pasteKeyScreen() {
    return new Promise((resolve) => {
      screen(`<h1 class="lock-title">Conectar este aparelho</h1>
        <p class="lock-sub">No aparelho que já usa o Finance, abra <b>Configurações → Conectar outro aparelho</b> e aponte a câmera para o QR code. Ou cole aqui o link ou o código de recuperação.</p>
        <textarea id="keyPaste" class="lock-text" rows="3" placeholder="Cole o link ou o código"></textarea>
        <p class="lock-msg" id="keyMsg" role="alert"></p>
        <div class="lock-actions"><button type="button" class="btn primary" id="keyGo">Conectar</button><button type="button" class="btn" id="keyBack">Voltar</button></div>`);
      $("keyGo").onclick = () => { const s = extractSecret($("keyPaste").value); if (s) resolve(s); else $("keyMsg").textContent = "Não reconheci esse código. Confira se copiou tudo."; };
      $("keyBack").onclick = () => resolve(null);
    });
  }

  function recoveryScreen(secret) {
    return new Promise((resolve) => {
      screen(`<h1 class="lock-title">Guarde seu código de recuperação</h1>
        <p class="lock-sub">Se você perder ou trocar todos os seus aparelhos, só este código traz seus dados de volta. Ninguém mais tem uma cópia, nem o servidor. Salve num lugar seguro, como o app de senhas ou as notas protegidas do celular.</p>
        <code class="recovery" id="recCode">${secret.match(/.{1,11}/g).join(" ")}</code>
        <div class="lock-actions"><button type="button" class="btn" id="recCopy">Copiar código</button></div>
        <label class="check lock-check"><input type="checkbox" id="recOk"> Guardei o código</label>
        <div class="lock-actions"><button type="button" class="btn primary" id="recGo" disabled>Continuar</button></div>`);
      $("recCopy").onclick = () => navigator.clipboard.writeText(secret).then(() => { $("recCopy").textContent = "Copiado"; }, () => { getSelection().selectAllChildren($("recCode")); });
      $("recOk").onchange = () => { $("recGo").disabled = !$("recOk").checked; };
      $("recGo").onclick = resolve;
    });
  }

  async function firstRun() {
    return new Promise((resolve) => {
      screen(`<div class="lk-brand"><img class="lock-icon" src="icon-192.png" alt=""><span>Finance</span></div>
        <h1 class="lock-hero">Seu dinheiro,<br>em ordem.</h1>
        <p class="lock-sub">Contas, cartões, reserva e a divisão com quem mora com você, num lugar só.</p>
        <ul class="lk-feats"><li>Criptografado</li><li>Sincroniza entre aparelhos</li><li>Sem anúncios</li></ul>
        <div class="lock-actions col"><button type="button" class="btn primary" id="frLogin">Já uso o Finance: entrar</button><button type="button" class="btn" id="frNew">Começar do zero</button><button type="button" class="linkbtn lk-demo" id="frDemo">Só quero ver como funciona (demonstração)</button></div>`);
      $("frNew").onclick = () => resolve("new");
      $("frDemo").onclick = () => resolve("demo");
      $("frLogin").onclick = () => resolve("login");
    });
  }

  // entrar num aparelho novo: nome e PIN; resolve com a chave, ou null para voltar
  async function loginFlow() {
    while (true) {
      const name = await new Promise((resolve) => {
        screen(`<h1 class="lock-title">Entrar</h1>
          <p class="lock-sub">Digite o nome que você escolheu no app, em ⚙ → Entrar com nome e PIN.</p>
          <input id="lgName" class="lock-text" autocomplete="username" autocapitalize="none" placeholder="Seu nome no app" value="${(LS.get("lastName") || "").replace(/"/g, "")}">
          <p class="lock-msg" id="lgMsg" role="alert">${loginFlow.msg || ""}</p>
          <div class="lock-actions col"><button type="button" class="btn primary" id="lgGo">Continuar</button><button type="button" class="btn" id="lgCode">Usar link ou código de recuperação</button><button type="button" class="btn" id="lgBack">Voltar</button></div>`);
        loginFlow.msg = "";
        const go = () => { const n = normName($("lgName").value); if (validName(n)) resolve(n); else $("lgMsg").textContent = "Use de 3 a 30 letras ou números."; };
        $("lgGo").onclick = go;
        $("lgName").onkeydown = (e) => { if (e.key === "Enter") go(); };
        $("lgCode").onclick = () => resolve("#code");
        $("lgBack").onclick = () => resolve(null);
        setTimeout(() => $("lgName") && $("lgName").focus(), 50);
      });
      if (!name) return null;
      if (name === "#code") { const s = await pasteKeyScreen(); if (s) return { secret: s, pin: await choosePin("Crie um PIN para este aparelho") }; continue; }
      LS.set("lastName", name);
      let r = await askPin({ title: "Digite seu PIN", sub: name });
      while (true) {
        let res;
        try { res = await loginAccount(name, r.pin); } catch (e) { r = await r.again("Sem conexão com o servidor. Confira a internet e digite de novo."); continue; }
        if (res.secret) return { secret: res.secret, pin: r.pin, name };
        if (res.error === "unknown") { loginFlow.msg = `Não achei o nome "${name}". Confira como você salvou.`; break; }
        if (res.error === "wrong") { r = await r.again(`PIN incorreto. ${res.left === 1 ? "Mais 1 erro trava" : `Mais ${res.left} erros travam`} por 1 hora.`); continue; }
        if (res.error === "locked") { r = await r.again(`Muitas tentativas. Tente de novo em ${res.minutes} minutos.`); continue; }
        if (res.error === "blocked") { loginFlow.msg = "A entrada com nome e PIN foi travada por segurança. Use o código de recuperação, ou abra o app num aparelho já conectado e salve o nome de novo em ⚙."; break; }
        r = await r.again("Não consegui entrar. Tente de novo.");
      }
    }
  }

  function throttleWait() {
    const f = LS.get("fails") || { n: 0, until: 0 };
    return Math.max(0, f.until - Date.now());
  }
  function registerFail() {
    const f = LS.get("fails") || { n: 0, until: 0 };
    f.n++;
    if (f.n >= 5) f.until = Date.now() + Math.min(3600e3, 30e3 * 2 ** (f.n - 5));
    LS.set("fails", f);
  }

  async function unlockFlow() {
    let resetting = false;
    const links = [{ label: "Esqueci o PIN", run: () => { resetting = true; recover(); } }];
    let resolveRecovered;
    const recovered = new Promise((r) => { resolveRecovered = r; });
    async function recover() {
      const secret = await pasteKeyScreen();
      if (!secret) { resetting = false; start(); return; }
      const pin = await choosePin("Crie um PIN novo");
      resetLocal();
      await wrapSecret(secret, pin);
      resolveRecovered(secret);
    }
    let attempt;
    const start = () => { attempt = askPin({ title: "Digite seu PIN", sub: "Finance", links, quick: true }); loop(); };
    let resolveDone;
    const done = new Promise((r) => { resolveDone = r; });
    async function loop() {
      let r = await attempt;
      while (!resetting) {
        const wait = throttleWait();
        if (wait > 0) { r = await r.again(`Muitas tentativas. Espere ${Math.ceil(wait / 1000)} segundos.`); continue; }
        const secret = await unwrapSecret(r.pin);
        if (secret) { LS.del("fails"); resolveDone(secret); return; }
        registerFail();
        r = await r.again("PIN incorreto.");
      }
    }
    start();
    return Promise.race([done, recovered]);
  }

  // demonstração: dados de exemplo só na memória, sem PIN e sem servidor
  async function startDemo(hooks) {
    closeLock(); document.onkeydown = null;
    const st = window.LCDemo.store(hooks);
    await st.start();
    return st;
  }

  async function boot(hooks) {
    if (window.LCDemo && window.LCDemo.wanted()) return startDemo(hooks);
    if (!cfg.url || !cfg.anonKey) {
      screen(`<h1 class="lock-title">Falta configurar o servidor</h1><p class="lock-sub">Preencha o endereço e a chave pública do Supabase no arquivo <code>config.js</code>.</p>`);
      return new Promise(() => {});
    }
    let secret = null;
    const m = location.hash.match(/chave=([A-Za-z0-9_-]{43})/);
    if (m) { history.replaceState(null, "", location.pathname + location.search); }

    if (m) {
      secret = m[1];
      const pin = await choosePin("Crie um PIN para este aparelho");
      resetLocal();
      await wrapSecret(secret, pin);
    } else if (LS.get("wrapped")) {
      secret = await unlockFlow();
    } else {
      while (!secret) {
        const how = await firstRun();
        if (how === "demo" && window.LCDemo) return startDemo(hooks);
        if (how === "new") {
          const s = toUrl(b64(rand(32)));
          const pin = await choosePin("Crie seu PIN");
          await wrapSecret(s, pin);
          await recoveryScreen(s);
          LS.set("onboard", true); // o app abre o assistente para configurar salário, cartões e divisão
          secret = s;
        } else {
          const got = await loginFlow();
          if (got) { resetLocal(); await wrapSecret(got.secret, got.pin); if (got.name) LS.set("account", got.name); secret = got.secret; }
        }
      }
    }
    closeLock();
    document.onkeydown = null;
    const s = await openSession(secret);
    const store = makeStore(s, hooks);
    await store.start();
    const sync = () => store.sync();
    autoLock(hooks);
    return Object.assign(store, {
      secret: () => s.secret,
      // canal compartilhado entre duas contas (ex.: o acerto da divisão): outro cofre, com uma chave que só as duas têm
      newLinkKey: () => toUrl(b64(rand(32))),
      validLinkKey: (k) => validSecret(k),
      async linkPut(k, doc, obj) {
        const ls = await openSession(k), r = await seal(ls, obj);
        await rpc("lc_put", { p_vault: ls.vault, p_token: ls.token, p_doc: doc, p_iv: r.iv, p_data: r.data, p_deleted: false });
      },
      async linkGet(k) {
        const ls = await openSession(k), out = {};
        for (const row of (await rpc("lc_get", { p_vault: ls.vault, p_since: null })) || []) {
          if (row.deleted || !row.data) continue;
          try { out[row.doc_id] = await unseal(ls, row); } catch (e) {}
        }
        return out;
      },
      // código curto do cofre, para comparar aparelhos
      vaultTag: () => s.vault.slice(0, 4).toUpperCase(),
      linkUrl: () => location.origin + location.pathname + "#chave=" + s.secret,
      async changePin() {
        const pin = await choosePin("Crie um PIN novo");
        await wrapSecret(s.secret, pin);
        closeLock(); document.onkeydown = null;
        // o PIN de entrada em outros aparelhos acompanha o PIN novo
        if (LS.get("account")) { try { await registerAccount(s, LS.get("account"), pin); } catch (e) { return "account-failed"; } }
      },
      account: () => LS.get("account"),
      normName,
      // salva o nome para entrar em outros aparelhos; pede o PIN deste aparelho para confirmar
      async setAccount(raw) {
        const name = normName(raw);
        if (!validName(name)) return "invalid";
        let r = await askPin({ title: "Confirme seu PIN", sub: `Para entrar como ${name} em outros aparelhos` });
        while (!(await unwrapSecret(r.pin))) r = await r.again("PIN incorreto.");
        screen(`<h1 class="lock-title">Salvando…</h1>`);
        try { await sync(); await registerAccount(s, name, r.pin); return "ok"; }
        catch (e) { return /taken/.test(e.body || "") ? "taken" : "error"; }
        finally { closeLock(); document.onkeydown = null; }
      },
      async lockNow() { await relock(hooks); },
      quickSetup: (methods, extra) => quickSetup(s, methods, extra).catch(() => {}),
      quickTake: () => quickTake(s).catch(() => []),
      quickDrop, quickBack,
      disconnect() { resetLocal(); location.reload(); },
    });
  }

  function resetLocal() { ["wrapped", "cache", "pending", "since", "fails", "account", "qpub", "qpriv", "qinbox", "qmethods", "qcats", "qpartner"].forEach(LS.del); }

  async function relock(hooks) {
    let r = await askPin({ title: "Digite seu PIN", sub: "Finance", quick: true });
    while (true) {
      const wait = throttleWait();
      if (wait > 0) { r = await r.again(`Muitas tentativas. Espere ${Math.ceil(wait / 1000)} segundos.`); continue; }
      if (await unwrapSecret(r.pin)) { LS.del("fails"); break; }
      registerFail();
      r = await r.again("PIN incorreto.");
    }
    closeLock();
    document.onkeydown = null;
    if (hooks && hooks.onQuick && (LS.get("qinbox") || []).length) hooks.onQuick();
  }

  // bloqueia de novo depois de 5 minutos fora do app
  function autoLock(hooks) {
    let hiddenAt = 0;
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") hiddenAt = Date.now();
      else if (hiddenAt && Date.now() - hiddenAt > 5 * 60e3 && lock().hidden) relock(hooks);
    });
  }

  window.LCVault = { boot, extractSecret };
})();
