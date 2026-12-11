/**
 * The script a shop adds to its site. Plain JavaScript, no dependencies, written to run in old browsers too.
 * Rules it keeps: it never throws into the page, it writes the owner's text with textContent only (never as HTML),
 * its styles live in a shadow root, and it sets no cookie and sends no activity before consent.
 *
 * The body below must not contain a backtick or a dollar-brace: it is one raw template string.
 */
const BODY = String.raw`
  if (window.__inboxmillLoaded) return;
  window.__inboxmillLoaded = true;

  var doc = document;
  var tag = doc.currentScript || doc.querySelector('script[src*="/s.js"]');
  var consent = !!tag && tag.getAttribute("data-consent") === "granted";
  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var COOKIE = "im_v";
  var waiting = [];
  var vid = null;
  var im = null;
  var forms = null;
  var showing = false;
  var lastProduct = "";
  var soldOut = false;

  function noop() {}
  function store(key, value) {
    try {
      if (value === undefined) return window.localStorage.getItem(key);
      window.localStorage.setItem(key, value);
    } catch (e) {}
    return null;
  }
  function newId() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    var b = new Uint8Array(16);
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(b);
    else for (var i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
    b[6] = (b[6] & 15) | 64;
    b[8] = (b[8] & 63) | 128;
    var h = "";
    for (var j = 0; j < 16; j++) h += (b[j] + 256).toString(16).slice(1) + (j === 3 || j === 5 || j === 7 || j === 9 ? "-" : "");
    return h;
  }
  function readCookie() {
    var m = doc.cookie.match(/(?:^|; )im_v=([^;]+)/);
    return m && UUID.test(m[1]) ? m[1] : null;
  }
  function writeCookie(value, days) {
    doc.cookie = COOKIE + "=" + value + "; path=/; max-age=" + days * 86400 + "; SameSite=Lax" + (location.protocol === "https:" ? "; Secure" : "");
  }
  function visitor() {
    if (!consent) return null;
    if (!vid) vid = readCookie() || newId();
    writeCookie(vid, 365);
    return vid;
  }

  // The token an email link carries. Taken off the address bar at once so it is not shared or bookmarked.
  try {
    var q = new URLSearchParams(location.search);
    if (q.get("_im")) {
      im = q.get("_im");
      q.delete("_im");
      var rest = q.toString();
      window.history.replaceState(window.history.state, "", location.pathname + (rest ? "?" + rest : "") + location.hash);
    }
  } catch (e) {}

  var zone;
  try {
    zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch (e) {}

  function send(ev) {
    var v = visitor();
    if (!v) {
      if (waiting.length < 20) waiting.push(ev);
      return;
    }
    ev.v = v;
    ev.tz = zone;
    if (im) {
      ev.im = im;
      im = null;
    }
    var body = JSON.stringify(ev);
    try {
      if (navigator.sendBeacon && navigator.sendBeacon(BASE + "/events", body)) return;
    } catch (e) {}
    try {
      fetch(BASE + "/events", { method: "POST", body: body, keepalive: true, mode: "cors", credentials: "omit" }).catch(noop);
    } catch (e) {}
  }

  function pageView() {
    send({ kind: "page_view", url: location.href, title: doc.title });
  }

  function first(v) {
    return Array.isArray(v) ? v[0] : v;
  }
  function productFrom(node) {
    if (!node || typeof node !== "object") return null;
    if (Array.isArray(node)) {
      for (var i = 0; i < node.length; i++) {
        var hit = productFrom(node[i]);
        if (hit) return hit;
      }
      return null;
    }
    var type = node["@type"];
    if (type === "Product" || (Array.isArray(type) && type.indexOf("Product") >= 0)) {
      var offer = first(node.offers) || {};
      var image = first(node.image);
      // Sold out only when every way to buy it says so.
      var offers = Array.isArray(node.offers) ? node.offers : node.offers ? [node.offers] : [];
      var gone = 0;
      for (var g = 0; g < offers.length; g++) if (/(OutOfStock|SoldOut|Discontinued)$/.test((offers[g] && offers[g].availability) || "")) gone++;
      return {
        out: offers.length > 0 && gone === offers.length,
        id: node.sku || node.productID || node["@id"] || undefined,
        name: node.name,
        price: offer.price || offer.lowPrice || undefined,
        url: node.url || offer.url || location.href,
        image: image && typeof image === "object" ? image.url : image
      };
    }
    return productFrom(node["@graph"]);
  }
  function sendProduct(p) {
    if (!p || (!p.id && !p.name)) return;
    var key = String(p.id || p.name) + "|" + location.pathname;
    shownProduct = p;
    soldOut = !!p.out;
    placeStock();
    if (key === lastProduct) return;
    lastProduct = key;
    send({ kind: "product_view", url: location.href, title: doc.title, product: p });
  }

  // ---- cart ----
  // Abandoned-cart flows need to know a cart was filled. Any shop can say so with inboxmill.push(["cart", product]);
  // WooCommerce is recognised by itself: its "added to cart" event, its add-to-cart form, and its checkout page.
  var shownProduct = null;
  var lastCart = 0;
  var lastCartKey = "";
  function sendCart(p) {
    // The same product twice within two seconds is one click seen twice; two products are two.
    var now = Date.now();
    var key = p ? String(p.id || p.name || "") : "";
    if (now - lastCart < 2000 && (!key || key === lastCartKey)) return;
    lastCart = now;
    lastCartKey = key;
    send({ kind: "add_to_cart", url: location.href, title: doc.title, product: p && (p.id || p.name) ? p : undefined });
  }
  function sendUncart(p) {
    if (p && (p.id || p.name)) send({ kind: "remove_from_cart", url: location.href, title: doc.title, product: p });
  }
  function watchCart() {
    try {
      var jq = window.jQuery;
      if (jq && jq(doc.body).on) {
        jq(doc.body).on("added_to_cart", function (e, fragments, hash, button) {
          var b = button && button[0];
          var id = b && b.getAttribute && (b.getAttribute("data-product_sku") || b.getAttribute("data-product_id"));
          sendCart(id ? { id: id, name: b.getAttribute("aria-label") || undefined } : shownProduct);
        });
        jq(doc.body).on("removed_from_cart", function (e, fragments, hash, button) {
          var b = button && button[0];
          sendUncart(b && b.getAttribute && { id: b.getAttribute("data-product_sku") || b.getAttribute("data-product_id") });
        });
      }
    } catch (e) {}
    doc.addEventListener(
      "submit",
      function (e) {
        var f = e.target;
        if (f && f.classList && f.classList.contains("cart") && f.querySelector('[name="add-to-cart"]')) sendCart(shownProduct);
      },
      true
    );
    var body = doc.body && doc.body.classList;
    if (body && body.contains("woocommerce-checkout") && !body.contains("woocommerce-order-received")) send({ kind: "checkout", url: location.href, title: doc.title });
  }
  function findProduct() {
    var nodes = doc.querySelectorAll('script[type="application/ld+json"]');
    for (var i = 0; i < nodes.length; i++) {
      try {
        var p = productFrom(JSON.parse(nodes[i].textContent || ""));
        if (p) return sendProduct(p);
      } catch (e) {}
    }
  }

  // ---- forms ----

  var CSS =
    ":host{all:initial}" +
    "*{box-sizing:border-box;font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}" +
    ".veil{position:fixed;inset:0;z-index:2147483000;display:grid;place-items:center;padding:16px;background:rgba(12,18,34,.55)}" +
    ".card{position:relative;width:100%;max-width:420px;padding:28px;border-radius:16px;background:var(--bg);color:var(--ink);box-shadow:0 18px 50px rgba(12,18,34,.28)}" +
    ".slide{position:fixed;right:16px;bottom:16px;z-index:2147483000;width:calc(100% - 32px);max-width:360px}" +
    ".bar{position:fixed;left:0;right:0;bottom:0;z-index:2147483000;display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:10px 16px;padding:12px 52px 12px 16px;background:var(--bg);color:var(--ink);box-shadow:0 -6px 24px rgba(12,18,34,.16)}" +
    ".inline{max-width:480px;padding:24px;border-radius:16px;background:var(--bg);color:var(--ink);border:1px solid rgba(12,18,34,.12)}" +
    "h2{margin:0 0 8px;font-size:22px;line-height:1.2;font-weight:700;color:inherit}" +
    ".bar h2{margin:0;font-size:15px}" +
    "p{margin:0 0 16px;font-size:15px;line-height:1.5;color:inherit;opacity:.85}" +
    ".bar p{margin:0;font-size:14px}" +
    "form{display:flex;flex-direction:column;gap:10px;margin:0}" +
    ".bar form{flex-direction:row;flex-wrap:wrap;justify-content:center}" +
    "label{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}" +
    "input{width:100%;height:44px;padding:0 12px;font-size:16px;color:#14213d;background:#fff;border:1px solid rgba(12,18,34,.25);border-radius:10px}" +
    ".bar input{width:210px;height:40px}" +
    "input:focus-visible,button:focus-visible{outline:3px solid var(--accent);outline-offset:2px}" +
    ".go{height:44px;padding:0 18px;font-size:15px;font-weight:600;color:#fff;background:var(--accent);border:0;border-radius:10px;cursor:pointer}" +
    ".bar .go{height:40px}" +
    ".go[disabled]{opacity:.6;cursor:default}" +
    ".x{position:absolute;top:8px;right:8px;width:36px;height:36px;font-size:22px;line-height:1;color:inherit;background:transparent;border:0;border-radius:8px;cursor:pointer;opacity:.7}" +
    ".bar .x{top:50%;margin-top:-18px}" +
    ".x:hover{opacity:1}" +
    ".trap{position:absolute;left:-9999px;width:1px;height:1px;opacity:0}" +
    ".err{margin:0;font-size:14px;color:#b3261e;opacity:1}" +
    ".note{margin:-4px 0 0;font-size:12px;line-height:1.4}" +
    ".bar .note{flex-basis:100%;text-align:center;font-size:12px}" +
    ".ok{margin:0;font-size:16px;font-weight:600;opacity:1}" +
    "@media (prefers-reduced-motion:no-preference){.card,.slide{animation:in .25s ease-out}.bar{animation:up .25s ease-out}}" +
    "@keyframes in{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}" +
    "@keyframes up{from{transform:translateY(100%)}to{transform:none}}";

  function el(name, cls, text) {
    var n = doc.createElement(name);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    return n;
  }
  function colour(v, fallback) {
    return /^#[0-9a-fA-F]{6}$/.test(v) ? v : fallback;
  }

  // Builds one form. opts.preview: nothing is sent and nothing is remembered.
  function render(form, mount, opts) {
    var c = form.content || {};
    var kind = form.kind;
    var placed = kind === "embedded" || kind === "stock";
    var host = el("div");
    host.setAttribute("data-inboxmill", form.id);
    var root = host.attachShadow ? host.attachShadow({ mode: "open" }) : host;
    var style = el("style");
    style.textContent = CSS;
    root.appendChild(style);

    var box = el("div", kind === "popup" ? "card" : kind === "slide_in" ? "card slide" : kind === "bar" ? "bar" : "inline");
    box.style.setProperty("--bg", colour(c.background, "#ffffff"));
    box.style.setProperty("--ink", colour(c.ink, "#14213d"));
    box.style.setProperty("--accent", colour(c.accent, "#1f44d6"));
    var headingId = "im-h-" + form.id;
    var returnTo = doc.activeElement;

    var closed = false;
    function close(submitted) {
      if (closed) return;
      closed = true;
      if (host.parentNode) host.parentNode.removeChild(host);
      doc.removeEventListener("keydown", onKey);
      showing = false;
      if (!opts.preview) store("im_f_" + form.id, submitted ? "done" : String(Date.now()));
      try {
        if (kind === "popup" && returnTo && returnTo.focus) returnTo.focus();
      } catch (e) {}
    }
    function onKey(e) {
      if (e.key === "Escape") close(false);
      // Keep the Tab key inside an open popup.
      if (e.key === "Tab" && kind === "popup") {
        var items = box.querySelectorAll("input:not(.trap),button");
        if (!items.length) return;
        var firstItem = items[0];
        var lastItem = items[items.length - 1];
        var active = root.activeElement || doc.activeElement;
        if (e.shiftKey && active === firstItem) {
          e.preventDefault();
          lastItem.focus();
        } else if (!e.shiftKey && active === lastItem) {
          e.preventDefault();
          firstItem.focus();
        }
      }
    }

    if (!placed) {
      box.setAttribute("role", "dialog");
      box.setAttribute("aria-labelledby", headingId);
      if (kind === "popup") box.setAttribute("aria-modal", "true");
      var x = el("button", "x", "×");
      x.type = "button";
      x.setAttribute("aria-label", "Close");
      x.onclick = function () {
        close(false);
      };
      box.appendChild(x);
      doc.addEventListener("keydown", onKey);
    }

    var words = el("div");
    var h = el("h2", "", c.heading || "");
    h.id = headingId;
    words.appendChild(h);
    if (c.text) words.appendChild(el("p", "", c.text));
    box.appendChild(words);

    var f = el("form");
    f.noValidate = true;
    var name = null;
    if (c.askFirstName) {
      var nl = el("label", "", "First name");
      name = el("input");
      name.type = "text";
      name.id = "im-n-" + form.id;
      name.placeholder = "First name";
      name.autocomplete = "given-name";
      name.maxLength = 100;
      nl.htmlFor = name.id;
      f.appendChild(nl);
      f.appendChild(name);
    }
    var ml = el("label", "", "Email address");
    var mail = el("input");
    mail.type = "email";
    mail.id = "im-e-" + form.id;
    mail.placeholder = "Email address";
    mail.autocomplete = "email";
    mail.required = true;
    mail.maxLength = 320;
    ml.htmlFor = mail.id;
    f.appendChild(ml);
    f.appendChild(mail);
    var tel = null;
    if (c.askPhone) {
      var tl = el("label", "", "Phone number (optional)");
      tel = el("input");
      tel.type = "tel";
      tel.id = "im-t-" + form.id;
      tel.placeholder = "Phone, with country code (optional)";
      tel.autocomplete = "tel";
      tel.maxLength = 40;
      tl.htmlFor = tel.id;
      f.appendChild(tl);
      f.appendChild(tel);
      if (c.phoneNote) {
        var note = el("p", "note", c.phoneNote);
        note.id = "im-tn-" + form.id;
        tel.setAttribute("aria-describedby", note.id);
        f.appendChild(note);
      }
    }
    var trap = el("input", "trap");
    trap.type = "text";
    trap.name = "im_leave_empty"; // a name no browser fills in by itself
    trap.tabIndex = -1;
    trap.autocomplete = "off";
    trap.setAttribute("aria-hidden", "true");
    f.appendChild(trap);
    var go = el("button", "go", c.button || "Subscribe");
    go.type = "submit";
    f.appendChild(go);
    var err = el("p", "err");
    err.setAttribute("role", "alert");
    err.hidden = true;
    f.appendChild(err);
    box.appendChild(f);

    function fail(text) {
      err.textContent = text;
      err.hidden = false;
      go.disabled = false;
    }
    function thanks() {
      box.removeChild(f);
      words.textContent = "";
      // The heading that named the dialog is gone, so name it directly.
      box.removeAttribute("aria-labelledby");
      box.setAttribute("aria-label", c.heading || "Signup");
      var ok = el("p", "ok", c.success || "Thank you.");
      ok.setAttribute("role", "status");
      words.appendChild(ok);
      if (!opts.preview) store("im_f_" + form.id, "done");
      if (!placed && !opts.preview)
        setTimeout(function () {
          close(true);
        }, 4000);
    }
    f.onsubmit = function (e) {
      e.preventDefault();
      err.hidden = true;
      var email = (mail.value || "").trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail("Enter a valid email address.");
      go.disabled = true;
      if (opts.preview) return thanks();
      var body = JSON.stringify({ form: form.id, email: email, first_name: name ? name.value : undefined, v: visitor() || undefined, url: location.href, tz: zone, hp: trap.value, phone: tel && tel.value ? tel.value : undefined, product: kind === "stock" ? opts.product || undefined : undefined });
      fetch(BASE + "/subscribe", { method: "POST", body: body, mode: "cors", credentials: "omit" })
        .then(function (res) {
          if (res.ok) return thanks();
          return res
            .json()
            .catch(function () {
              return {};
            })
            .then(function (j) {
              fail((j && j.error) || "Something went wrong. Try again.");
            });
        })
        .catch(function () {
          fail("Something went wrong. Try again.");
        });
    };

    if (kind === "popup") {
      var veil = el("div", "veil");
      veil.onclick = function (e) {
        if (e.target === veil) close(false);
      };
      veil.appendChild(box);
      root.appendChild(veil);
    } else root.appendChild(box);

    (mount || doc.body).appendChild(host);
    if (!placed) showing = true;
    if (kind === "popup")
      try {
        mail.focus();
      } catch (e) {}
    if (!opts.preview) send({ kind: "form_view", url: location.href, form: form.id });
  }

  function pageMatches(pattern) {
    if (!pattern) return true;
    var parts = String(pattern).split("*");
    var re = "";
    for (var i = 0; i < parts.length; i++) re += (i ? ".*" : "") + parts[i].replace(/[.+?^$()|[\]{}\\]/g, "\\$&");
    try {
      return new RegExp(re, "i").test(location.pathname + location.search);
    } catch (e) {
      return true;
    }
  }
  function mayShow(form) {
    var seen = store("im_f_" + form.id);
    if (seen === "done") return false;
    var t = form.trigger || {};
    if (seen && Date.now() - Number(seen) < (t.againAfterDays || 0) * 86400000) return false;
    return pageMatches(t.pages);
  }
  function arm(form) {
    var t = form.trigger || {};
    var fired = false;
    function fire() {
      if (fired || showing) return;
      fired = true;
      render(form, null, {});
    }
    if (t.when === "scroll") {
      var onScroll = function () {
        var room = doc.documentElement.scrollHeight - window.innerHeight;
        var pct = room <= 0 ? 100 : (window.pageYOffset / room) * 100;
        if (pct >= (t.percent || 50)) {
          window.removeEventListener("scroll", onScroll);
          fire();
        }
      };
      window.addEventListener("scroll", onScroll, { passive: true });
      onScroll();
    } else if (t.when === "exit") {
      // A mouse leaving through the top of the window. Touch screens have no such sign, so they wait 30 seconds.
      doc.addEventListener("mouseout", function (e) {
        if (!e.relatedTarget && e.clientY <= 0) fire();
      });
      if ("ontouchstart" in window) setTimeout(fire, 30000);
    } else setTimeout(fire, Math.max(0, t.seconds || 0) * 1000);
  }
  // Back-in-stock forms stand on product pages and show only when the page says the product is sold out:
  // in its structured data, or with data-sold-out on the form's own spot (data-product then names it).
  function placeStock() {
    for (var i = 0; forms && i < forms.length; i++) {
      if (forms[i].kind !== "stock") continue;
      var spots = doc.querySelectorAll('[data-inboxmill-form="' + forms[i].id + '"]');
      for (var j = 0; j < spots.length; j++) {
        var spot = spots[j];
        var said = spot.hasAttribute("data-sold-out") && spot.getAttribute("data-sold-out") !== "false";
        if (spot.getAttribute("data-inboxmill-done") || !(said || soldOut)) continue;
        var named = spot.getAttribute("data-product");
        var product = named ? { id: named, url: location.href } : shownProduct || { name: doc.title, url: location.href };
        spot.setAttribute("data-inboxmill-done", "1");
        render(forms[i], spot, { product: product });
      }
    }
  }
  function placeForms() {
    if (!forms) return;
    placeStock();
    var armed = false;
    for (var i = 0; i < forms.length; i++) {
      var form = forms[i];
      if (form.kind === "stock") continue;
      if (form.kind === "embedded") {
        var spots = doc.querySelectorAll('[data-inboxmill-form="' + form.id + '"]');
        for (var j = 0; j < spots.length; j++) {
          if (spots[j].getAttribute("data-inboxmill-done")) continue;
          spots[j].setAttribute("data-inboxmill-done", "1");
          render(form, spots[j], {});
        }
      } else if (!armed && mayShow(form)) {
        // One at a time: the oldest live form that may show on this page.
        armed = true;
        arm(form);
      }
    }
  }
  function loadForms() {
    try {
      fetch(BASE + "/forms", { mode: "cors", credentials: "omit" })
        .then(function (r) {
          return r.json();
        })
        .then(function (j) {
          forms = (j && j.forms) || [];
          placeForms();
        })
        .catch(noop);
    } catch (e) {}
  }

  // ---- notifications ----
  // The page calls this from a click, for example on a "Notify me" button. The browser then asks the visitor.
  // The shop keeps a one-line file at /inboxmill-sw.js (or the path given) on its own site.
  function keyBytes(b64) {
    var raw = atob((b64 + "===".slice((b64.length + 3) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  function askPush(path) {
    try {
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !window.Notification) return;
      var v = visitor();
      if (!v) return;
      Notification.requestPermission()
        .then(function (answer) {
          if (answer !== "granted") return;
          return Promise.all([
            navigator.serviceWorker.register(typeof path === "string" && path.charAt(0) === "/" ? path : "/inboxmill-sw.js"),
            fetch(BASE + "/push", { mode: "cors", credentials: "omit" }).then(function (r) {
              return r.json();
            }),
          ]).then(function (got) {
            return navigator.serviceWorker.ready.then(function (reg) {
              return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(got[1].key) });
            });
          }).then(function (sub) {
            return fetch(BASE + "/push", { method: "POST", body: JSON.stringify({ v: v, url: location.href, sub: sub.toJSON() }), mode: "cors", credentials: "omit" });
          });
        })
        .catch(noop);
    } catch (e) {}
  }

  // ---- what the page can ask for ----

  function command(c) {
    try {
      if (!c || !c.length) return;
      var what = c[0];
      if (what === "consent") {
        consent = !!c[1];
        if (consent) {
          var held = waiting;
          waiting = [];
          for (var i = 0; i < held.length; i++) send(held[i]);
        } else {
          waiting = [];
          vid = null;
          writeCookie("", 0);
        }
      } else if (what === "page") {
        lastProduct = "";
        pageView();
        findProduct();
      } else if (what === "product") sendProduct(c[1]);
      else if (what === "cart") sendCart(c[1]);
      else if (what === "uncart") sendUncart(c[1]);
      else if (what === "checkout") send({ kind: "checkout", url: location.href, title: doc.title });
      else if (what === "show") {
        for (var k = 0; forms && k < forms.length; k++) if (forms[k].id === c[1] && !showing) render(forms[k], null, {});
      } else if (what === "preview") render(c[1], c[2] || null, { preview: true });
      else if (what === "push") askPush(c[1]);
    } catch (e) {}
  }
  var early = window.inboxmill && window.inboxmill.length ? window.inboxmill : [];
  window.inboxmill = { push: command };
  for (var n = 0; n < early.length; n++) command(early[n]);

  function start() {
    if (tag && tag.getAttribute("data-mode") === "preview") return;
    pageView();
    findProduct();
    watchCart();
    loadForms();
  }
  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", start);
  else start();
`;

/** The script text. `base` is where the app's public site endpoints live, for example https://mail.example.com/api/site. */
export function siteScript(base: string): string {
  return `(function(){"use strict";try{var BASE=${JSON.stringify(base)};(function(){${BODY}})();}catch(e){}})();`;
}
