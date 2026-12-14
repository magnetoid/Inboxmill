import { m, type T } from "@/lib/i18n/translate";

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
  // The built-in words, in the shop's customer language when the server sent them (WORDS); English otherwise.
  function w(english) {
    return (WORDS && WORDS[english]) || english;
  }
  function store(key, value) {
    try {
      if (value === undefined) return window.localStorage.getItem(key);
      window.localStorage.setItem(key, value);
    } catch (e) {}
    return null;
  }
  // For this visit only: gone when the tab closes.
  function visit(key, value) {
    try {
      if (value === undefined) return window.sessionStorage.getItem(key);
      window.sessionStorage.setItem(key, value);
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
    // The day this browser was first seen, kept like the cookie: only with consent.
    if (!store("im_day")) store("im_day", today());
    return vid;
  }
  function today() {
    return new Date().toDateString();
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

  // Where this visit came from, for forms that ask.
  try {
    var from = new URLSearchParams(location.search).get("utm_source");
    if (from) visit("im_src", from.slice(0, 100).toLowerCase());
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
  var pageNode = null;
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
      pageNode = node;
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
    shownAt = location.pathname;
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
  var shownAt = "";
  var lastCart = 0;
  var lastCartKey = "";
  function sendCart(p) {
    // The same product twice within two seconds is one click seen twice; two products are two.
    var now = Date.now();
    var key = p ? String(p.id || p.name || "") : "";
    if (now - lastCart < 2000 && (!key || key === lastCartKey)) return;
    lastCart = now;
    lastCartKey = key;
    cartChanged();
    send({ kind: "add_to_cart", url: location.href, title: doc.title, product: p && (p.id || p.name) ? p : undefined });
  }
  function sendUncart(p) {
    cartChanged();
    if (p && (p.id || p.name)) send({ kind: "remove_from_cart", url: location.href, title: doc.title, product: p });
  }
  // What is in the cart, as a number in the shop's currency, or null when nobody can say. Asked only when a form needs it.
  var cartTold = null;
  var cartAsked = null;
  function cartTotal() {
    if (cartTold !== null) return Promise.resolve(cartTold);
    if (cartAsked) return cartAsked;
    var body = doc.body && doc.body.classList;
    var get = function (url, read) {
      return fetch(url, { credentials: "same-origin" })
        .then(function (r) {
          return r.ok ? r.json() : null;
        })
        .then(function (j) {
          var n = j ? read(j) : null;
          return typeof n === "number" && isFinite(n) ? n : null;
        })
        .catch(function () {
          return null;
        });
    };
    if (window.Shopify)
      cartAsked = get("/cart.js", function (j) {
        return j.total_price / 100;
      });
    else if (body && (body.contains("woocommerce-js") || body.contains("woocommerce-no-js") || body.contains("woocommerce") || window.wc_cart_fragments_params))
      cartAsked = get("/wp-json/wc/store/v1/cart", function (j) {
        return Number(j.totals.total_price) / Math.pow(10, j.totals.currency_minor_unit);
      });
    else cartAsked = Promise.resolve(null);
    return cartAsked;
  }
  // A form that waits for a fuller cart gets another look. The shop needs a moment to know its own cart.
  function cartChanged() {
    cartAsked = null;
    if (forms) setTimeout(armForms, 1200);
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
    pageNode = null;
    var nodes = doc.querySelectorAll('script[type="application/ld+json"]:not([data-inboxmill-ld])');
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
    ".veil{position:fixed;inset:0;z-index:2147483000;display:grid;place-items:center;padding:16px;overflow-y:auto;background:rgba(12,18,34,.55)}" +
    ".card{position:relative;width:100%;max-width:420px;padding:28px;border-radius:16px;background:var(--bg);color:var(--ink);box-shadow:0 18px 50px rgba(12,18,34,.28)}" +
    ".slide{position:fixed;right:16px;bottom:16px;z-index:2147483000;width:calc(100% - 32px);max-width:360px;max-height:calc(100% - 32px);overflow-y:auto}" +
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
    ".skip{height:36px;font-size:14px;color:inherit;background:transparent;border:0;border-radius:8px;cursor:pointer;text-decoration:underline}" +
    ".wheelbox{position:relative;width:240px;height:240px;margin:4px auto 20px}" +
    ".wheel{position:absolute;inset:0;border-radius:50%;border:4px solid var(--ink);overflow:hidden}" +
    ".slice{position:absolute;left:50%;top:50%;width:104px;height:16px;margin-top:-8px;padding-right:8px;font-size:11px;line-height:16px;font-weight:600;text-align:right;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transform-origin:0 50%}" +
    ".pin{position:absolute;left:50%;top:-8px;margin-left:-10px;border:10px solid transparent;border-top:18px solid var(--ink);border-bottom:0;z-index:1}" +
    ".scratch{position:relative;width:100%;max-width:300px;height:150px;margin:4px auto 16px;border-radius:12px;overflow:hidden;background:#fff;color:#14213d;border:2px solid var(--accent)}" +
    ".under{position:absolute;inset:0;display:grid;place-items:center;padding:12px;text-align:center;font-size:20px;font-weight:700;overflow-wrap:anywhere}" +
    ".scratch canvas{position:absolute;inset:0;width:100%;height:100%;touch-action:none}" +
    ".scratch.open canvas{opacity:0;pointer-events:none;transition:opacity .4s}" +
    ".gifts{display:flex;justify-content:center;gap:14px;margin:12px 0 16px}" +
    ".gift{width:84px;height:84px;padding:0;background:none;border:0;border-radius:12px;color:var(--accent)}" +
    "button.gift{cursor:pointer}" +
    ".gift svg{display:block;width:100%;height:100%;overflow:visible}" +
    ".gift .lid{transform-origin:20% 40%;transition:transform .5s ease-out}" +
    ".gift.open .lid{transform:translate(-4px,-12px) rotate(-18deg)}" +
    ".gifts.done .gift:not(.open){opacity:.35}" +
    ".step{margin:0 0 4px;font-size:13px}" +
    ".q{margin:0 0 12px;font-size:17px;font-weight:600;opacity:1}" +
    ".answers{display:flex;flex-direction:column;gap:8px}" +
    ".answer{min-height:44px;padding:8px 14px;font-size:15px;text-align:left;color:inherit;background:transparent;border:1.5px solid currentColor;border-radius:10px;cursor:pointer}" +
    ".answer:hover{border-color:var(--accent)}" +
    ".picks{display:flex;flex-direction:column;gap:10px;margin:14px 0 0;padding:0;list-style:none}" +
    ".pick{display:flex;align-items:center;gap:12px;color:inherit;text-decoration:none;font-size:15px}" +
    ".pick:hover b{text-decoration:underline}" +
    ".pick b{display:block;font-weight:600}" +
    ".pick img{width:64px;height:64px;object-fit:cover;border-radius:8px;flex:none}" +
    ".pick:focus-visible{outline:3px solid var(--accent);outline-offset:2px;border-radius:8px}" +
    ".tab{position:fixed;left:16px;bottom:16px;z-index:2147483000;display:flex;align-items:center;max-width:calc(100% - 32px);border-radius:999px;background:var(--accent);box-shadow:0 8px 24px rgba(12,18,34,.28)}" +
    ".tab button{height:44px;padding:0 6px 0 18px;font-size:15px;font-weight:600;color:#fff;background:transparent;border:0;border-radius:999px;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
    ".tab button+button{flex:none;width:40px;padding:0;font-size:20px}" +
    ".won{margin:0 0 8px;font-size:20px;font-weight:700;opacity:1}" +
    ".code{display:inline-block;margin:0 0 12px;padding:8px 14px;font-size:18px;font-weight:700;letter-spacing:.04em;border:2px dashed var(--accent);border-radius:10px;user-select:all}" +
    "@media (prefers-reduced-motion:no-preference){.card,.slide,.tab{animation:in .25s ease-out}.bar{animation:up .25s ease-out}}" +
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

  // Which version of a form under an A/B test this browser sees. Steady for a visitor we may remember; otherwise drawn each time.
  function sideOf(form) {
    var v = visitor();
    if (!v) return Math.random() < 0.5 ? "a" : "b";
    var h = 0;
    var text = v + form.id;
    for (var i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
    return (h >>> 7) % 2 ? "b" : "a";
  }
  var still = false;
  try {
    still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch (e) {}
  function makeWheel(labels, c) {
    var n = labels.length;
    var part = 360 / n;
    // The last of an odd number would sit next to the first in the same colour, so it gets a third one.
    var paint = [
      [colour(c.accent, "#1f44d6"), "#ffffff"],
      ["#ffffff", "#14213d"],
      ["#dfe4ee", "#14213d"]
    ];
    var stops = [];
    var outer = el("div", "wheelbox");
    outer.setAttribute("aria-hidden", "true");
    var disc = el("div", "wheel");
    for (var i = 0; i < n; i++) {
      var tone = paint[i === n - 1 && n % 2 ? 2 : i % 2];
      stops.push(tone[0] + " " + i * part + "deg " + (i + 1) * part + "deg");
      var s = el("div", "slice", labels[i]);
      s.style.color = tone[1];
      s.style.transform = "rotate(" + ((i + 0.5) * part - 90) + "deg)";
      disc.appendChild(s);
    }
    disc.style.background = "conic-gradient(" + stops.join(",") + ")";
    outer.appendChild(el("div", "pin"));
    outer.appendChild(disc);
    return {
      node: outer,
      play: function (prize, after) {
        var turn = 360 * 5 - ((prize.index % n) + 0.5) * part;
        disc.style.transition = still ? "none" : "transform 4s cubic-bezier(.15,.75,.2,1)";
        disc.style.transform = "rotate(" + turn + "deg)";
        setTimeout(after, still ? 0 : 4200);
      }
    };
  }

  // A card to scratch. Covered until somebody has signed up; then the prize lies under it.
  function makeScratch(labels, c) {
    var outer = el("div", "scratch");
    var under = el("div", "under");
    var canvas = el("canvas");
    var W = 600;
    var H = 300;
    canvas.width = W;
    canvas.height = H;
    canvas.setAttribute("aria-hidden", "true");
    under.setAttribute("aria-hidden", "true");
    outer.appendChild(under);
    outer.appendChild(canvas);
    var g = canvas.getContext && canvas.getContext("2d");
    if (g) {
      g.fillStyle = colour(c.accent, "#1f44d6");
      g.fillRect(0, 0, W, H);
      g.strokeStyle = "rgba(255,255,255,.18)";
      g.lineWidth = 10;
      for (var i = -H; i < W; i += 40) {
        g.beginPath();
        g.moveTo(i, H);
        g.lineTo(i + H, 0);
        g.stroke();
      }
      g.fillStyle = "#ffffff";
      g.textAlign = "center";
      g.textBaseline = "middle";
      var size = 44;
      do g.font = "700 " + size + "px system-ui,sans-serif";
      while (g.measureText(w("Scratch here")).width > W - 60 && (size -= 4) > 16);
      g.fillText(w("Scratch here"), W / 2, H / 2);
    }
    return {
      node: outer,
      say: "Scratch the card to see your prize",
      play: function (prize, after) {
        under.textContent = prize.label;
        var over = false;
        var finish = function () {
          if (over) return;
          over = true;
          outer.className = "scratch open";
          setTimeout(after, still ? 0 : 900);
        };
        var show = el("button", "skip", w("Show my prize"));
        show.type = "button";
        show.onclick = finish;
        outer.parentNode.insertBefore(show, outer.nextSibling);
        if (!g) return finish();
        g.globalCompositeOperation = "destination-out";
        g.lineWidth = 64;
        g.lineCap = "round";
        g.strokeStyle = "#000";
        var last = null;
        var at = function (e) {
          var r = canvas.getBoundingClientRect();
          return [((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H];
        };
        canvas.onpointerdown = function (e) {
          last = at(e);
          try {
            canvas.setPointerCapture(e.pointerId);
          } catch (x) {}
        };
        canvas.onpointermove = function (e) {
          if (!last) return;
          var p = at(e);
          g.beginPath();
          g.moveTo(last[0], last[1]);
          g.lineTo(p[0], p[1]);
          g.stroke();
          last = p;
        };
        canvas.onpointerup = canvas.onpointercancel = function () {
          last = null;
          var bare = 0;
          var all = 0;
          var d = g.getImageData(0, 0, W, H).data;
          for (var i = 3; i < d.length; i += 4 * 37) {
            all++;
            if (d[i] < 128) bare++;
          }
          if (bare / all > 0.35) finish();
        };
        show.focus();
      }
    };
  }
  // Three boxes. What is inside was drawn already; which one is opened makes no difference.
  function makeGifts() {
    var outer = el("div", "gifts");
    var NS = "http://www.w3.org/2000/svg";
    var draw = function (host) {
      var svg = doc.createElementNS(NS, "svg");
      svg.setAttribute("viewBox", "0 0 60 60");
      svg.setAttribute("aria-hidden", "true");
      var part = function (d, fill, parent) {
        var p = doc.createElementNS(NS, "path");
        p.setAttribute("d", d);
        p.setAttribute("fill", fill);
        parent.appendChild(p);
      };
      part("M9 28h42v25a3 3 0 0 1-3 3H12a3 3 0 0 1-3-3z", "currentColor", svg);
      part("M26 28h8v28h-8z", "#ffffff", svg);
      var lid = doc.createElementNS(NS, "g");
      lid.setAttribute("class", "lid");
      part("M30 17C22 4 10 8 16 15c3 3 9 3 14 2zm0 0C38 4 50 8 44 15c-3 3-9 3-14 2z", "currentColor", lid);
      part("M6 17h48v11H6z", "currentColor", lid);
      part("M26 17h8v11h-8z", "#ffffff", lid);
      svg.appendChild(lid);
      host.appendChild(svg);
    };
    for (var i = 0; i < 3; i++) {
      var still1 = el("div", "gift");
      draw(still1);
      outer.appendChild(still1);
    }
    return {
      node: outer,
      say: "Choose a box",
      play: function (prize, after) {
        outer.textContent = "";
        var opened = false;
        var one = function (n) {
          var b = el("button", "gift");
          b.type = "button";
          b.setAttribute("aria-label", w("Box {n}").replace("{n}", String(n)));
          draw(b);
          b.onclick = function () {
            if (opened) return;
            opened = true;
            b.className = "gift open";
            outer.className = "gifts done";
            setTimeout(after, still ? 0 : 900);
          };
          outer.appendChild(b);
          return b;
        };
        var firstBox = one(1);
        one(2);
        one(3);
        firstBox.focus();
      }
    };
  }
  function makeGame(c) {
    var g = c.wheel;
    if (!g || !g.labels || g.labels.length < 2) return null;
    return g.game === "scratch" ? makeScratch(g.labels, c) : g.game === "gift" ? makeGifts() : makeWheel(g.labels, c);
  }
  function picture(src) {
    if (!/^https?:/i.test(src || "")) return null;
    var img = el("img");
    img.src = src;
    img.alt = "";
    img.loading = "lazy";
    // A picture the shop took away leaves an empty frame, not a broken one.
    img.onerror = function () {
      if (img.parentNode) img.parentNode.removeChild(img);
    };
    return img;
  }

  // The tab that stays after a form was closed, and opens it again.
  var tabUp = null;
  function showTab(form, words, accent, opts) {
    if (tabUp || showing || (!opts.preview && visit("im_t_" + form.id))) return;
    var host = el("div");
    host.setAttribute("data-inboxmill-tab", form.id);
    var root = host.attachShadow ? host.attachShadow({ mode: "open" }) : host;
    var style = el("style");
    style.textContent = CSS;
    root.appendChild(style);
    var box = el("div", "tab");
    box.style.setProperty("--accent", colour(accent, "#1f44d6"));
    tabUp = host;
    var gone = function () {
      if (host.parentNode) host.parentNode.removeChild(host);
      tabUp = null;
    };
    var open = el("button", "", words);
    open.type = "button";
    open.onclick = function () {
      if (showing) return;
      gone();
      render(form, null, opts);
    };
    var away = el("button", "", "×");
    away.type = "button";
    away.setAttribute("aria-label", w("Close"));
    away.onclick = function () {
      gone();
      if (!opts.preview) visit("im_t_" + form.id, "1");
    };
    box.appendChild(open);
    box.appendChild(away);
    root.appendChild(box);
    doc.body.appendChild(host);
  }

  // Builds one form. opts.preview: nothing is sent and nothing is remembered.
  function render(form, mount, opts) {
    var side = form.contentB ? sideOf(form) : undefined;
    var c = (side === "b" ? form.contentB : form.content) || {};
    var wheel = makeGame(c);
    var quiz = c.quiz && c.quiz.questions && c.quiz.questions.length ? c.quiz : null;
    var answers = {};
    var picks = null;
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
    // Whoever signed up never sees this form again, however they close it.
    var signedUp = false;
    function close(submitted) {
      if (closed) return;
      closed = true;
      if (host.parentNode) host.parentNode.removeChild(host);
      doc.removeEventListener("keydown", onKey);
      showing = false;
      if (!opts.preview) store("im_f_" + form.id, submitted || signedUp ? "done" : String(Date.now()));
      try {
        if (kind === "popup" && returnTo && returnTo.focus) returnTo.focus();
      } catch (e) {}
      if (!placed && c.teaser && !submitted && !signedUp) showTab(form, c.teaser, c.accent, opts);
    }
    function onKey(e) {
      if (e.key === "Escape") close(false);
      // Keep the Tab key inside an open popup.
      if (e.key === "Tab" && kind === "popup") {
        var items = box.querySelectorAll("input:not(.trap),button,a[href]");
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
      x.setAttribute("aria-label", w("Close"));
      x.onclick = function () {
        close(false);
      };
      box.appendChild(x);
      doc.addEventListener("keydown", onKey);
    }

    if (wheel) box.appendChild(wheel.node);
    var words = el("div");
    var h = el("h2", "", c.heading || "");
    h.id = headingId;
    words.appendChild(h);
    if (c.text) words.appendChild(el("p", "", c.text));
    box.appendChild(words);

    var f = el("form");
    f.noValidate = true;
    // With two steps, everything but the email waits in a form of its own until the email is safe.
    var more = c.steps && (c.askFirstName || c.askPhone) ? el("form") : null;
    if (more) more.noValidate = true;
    var name = null;
    if (c.askFirstName) {
      var nl = el("label", "", w("First name"));
      name = el("input");
      name.type = "text";
      name.id = "im-n-" + form.id;
      name.placeholder = w("First name");
      name.autocomplete = "given-name";
      name.maxLength = 100;
      nl.htmlFor = name.id;
      (more || f).appendChild(nl);
      (more || f).appendChild(name);
    }
    var ml = el("label", "", w("Email address"));
    var mail = el("input");
    mail.type = "email";
    mail.id = "im-e-" + form.id;
    mail.placeholder = w("Email address");
    mail.autocomplete = "email";
    mail.required = true;
    mail.maxLength = 320;
    ml.htmlFor = mail.id;
    f.appendChild(ml);
    f.appendChild(mail);
    var tel = null;
    if (c.askPhone) {
      var tl = el("label", "", w("Phone number (optional)"));
      tel = el("input");
      tel.type = "tel";
      tel.id = "im-t-" + form.id;
      tel.placeholder = w("Phone, with country code (optional)");
      tel.autocomplete = "tel";
      tel.maxLength = 40;
      tl.htmlFor = tel.id;
      (more || f).appendChild(tl);
      (more || f).appendChild(tel);
      if (c.phoneNote) {
        var note = el("p", "note", c.phoneNote);
        note.id = "im-tn-" + form.id;
        tel.setAttribute("aria-describedby", note.id);
        (more || f).appendChild(note);
      }
    }
    var trap = el("input", "trap");
    trap.type = "text";
    trap.name = "im_leave_empty"; // a name no browser fills in by itself
    trap.tabIndex = -1;
    trap.autocomplete = "off";
    trap.setAttribute("aria-hidden", "true");
    f.appendChild(trap);
    var go = el("button", "go", c.button || w("Subscribe"));
    go.type = "submit";
    f.appendChild(go);
    var err = el("p", "err");
    err.setAttribute("role", "alert");
    err.hidden = true;
    f.appendChild(err);
    if (quiz) askQuestion(0);
    else box.appendChild(f);
    var prize = null;
    var button = go;
    var current = f;

    // One question at a time; after the last one comes the email.
    function askQuestion(n) {
      var q = quiz.questions[n];
      var part = el("div");
      var id = "im-q-" + form.id;
      part.setAttribute("role", "group");
      part.setAttribute("aria-labelledby", id);
      if (quiz.questions.length > 1) part.appendChild(el("p", "step", w("Question {n} of {all}").replace("{n}", String(n + 1)).replace("{all}", String(quiz.questions.length))));
      var ask = el("p", "q", q.text);
      ask.id = id;
      part.appendChild(ask);
      var list = el("div", "answers");
      var go1 = function (i) {
        var b = el("button", "answer", q.options[i]);
        b.type = "button";
        b.onclick = function () {
          answers[q.key] = i;
          box.removeChild(part);
          while (words.lastChild !== h) words.removeChild(words.lastChild);
          if (n + 1 < quiz.questions.length) return askQuestion(n + 1);
          h.textContent = quiz.ask || w("Your answer is ready. Where can we write to you?");
          box.appendChild(f);
          mail.focus();
        };
        list.appendChild(b);
      };
      for (var i = 0; i < q.options.length; i++) go1(i);
      part.appendChild(list);
      if (n) {
        var back = el("button", "skip", w("Back"));
        back.type = "button";
        back.onclick = function () {
          box.removeChild(part);
          askQuestion(n - 1);
        };
        part.appendChild(back);
      }
      box.appendChild(part);
      // Not on the first one: a form on the page must not pull the page to itself.
      if (n || kind === "popup")
        setTimeout(function () {
          if (list.firstChild && part.parentNode) list.firstChild.focus();
        }, 0);
    }
    function fail(text) {
      err.textContent = text;
      err.hidden = false;
      button.disabled = false;
    }
    function finish() {
      if (!wheel || !prize) return thanks();
      button.disabled = true;
      err.hidden = true;
      if (wheel.say) {
        box.removeChild(current);
        while (words.lastChild !== h) words.removeChild(words.lastChild);
        h.textContent = w(wheel.say);
      }
      store1();
      wheel.play(prize, thanks);
    }
    // The email is in. The rest is asked for on a second step, which may be skipped.
    function stepTwo(ticket) {
      store1();
      box.removeChild(f);
      current = more;
      h.textContent = c.stepHeading || w("One more thing");
      while (words.lastChild !== h) words.removeChild(words.lastChild);
      button = el("button", "go", w("Finish"));
      button.type = "submit";
      var skip = el("button", "skip", w("Skip"));
      skip.type = "button";
      skip.onclick = function () {
        skip.disabled = true;
        finish();
      };
      more.appendChild(button);
      more.appendChild(skip);
      more.appendChild(err);
      more.onsubmit = function (e) {
        e.preventDefault();
        err.hidden = true;
        var n = name && name.value.trim();
        var p = tel && tel.value.trim();
        if (opts.preview || (!n && !p)) return finish();
        button.disabled = true;
        post({ form: form.id, ticket: ticket, first_name: n || undefined, phone: p || undefined }, finish);
      };
      box.appendChild(more);
      try {
        (name || tel).focus();
      } catch (e) {}
    }
    function store1() {
      signedUp = true;
      if (!opts.preview) store("im_f_" + form.id, "done");
    }
    function post(body, then) {
      fetch(BASE + "/subscribe", { method: "POST", body: JSON.stringify(body), mode: "cors", credentials: "omit" })
        .then(function (res) {
          return res
            .json()
            .catch(function () {
              return {};
            })
            .then(function (j) {
              if (res.ok) then(j || {});
              else fail((j && j.error) || w("Something went wrong. Try again."));
            });
        })
        .catch(function () {
          fail(w("Something went wrong. Try again."));
        });
    }
    function thanks() {
      if (closed) return;
      if (current.parentNode) box.removeChild(current);
      var extra = wheel && wheel.say && wheel.node.nextSibling;
      if (extra && extra.className === "skip") box.removeChild(extra);
      words.textContent = "";
      // The heading that named the dialog is gone, so name it directly.
      box.removeAttribute("aria-labelledby");
      box.setAttribute("aria-label", c.heading || w("Signup"));
      var ok = el("p", "ok", c.success || w("Thank you."));
      ok.setAttribute("role", "status");
      if (wheel && prize) {
        var won = el("div");
        won.setAttribute("role", "status");
        won.appendChild(el("p", "won", w(prize.code ? "You won: {prize}" : "Your spin: {prize}").replace("{prize}", function () {
          return prize.label;
        })));
        if (prize.code) {
          won.appendChild(el("p", "code", prize.code));
          won.appendChild(el("p", "", w("Use this code at the checkout. Copy it now: it is not shown again.")));
        }
        words.appendChild(won);
        ok.removeAttribute("role");
      }
      words.appendChild(ok);
      if (picks && picks.length) {
        ok.style.marginBottom = "14px";
        words.appendChild(el("h2", "", quiz.result || w("Picked for you")));
        var list = el("ul", "picks");
        for (var i = 0; i < picks.length; i++) {
          if (!/^https?:/i.test(picks[i].url || "")) continue;
          var li = el("li");
          var a = el("a", "pick");
          a.href = picks[i].url;
          var img = picture(picks[i].image);
          if (img) a.appendChild(img);
          var said = el("span");
          said.appendChild(el("b", "", picks[i].name));
          if (picks[i].price) said.appendChild(el("span", "", picks[i].price));
          a.appendChild(said);
          li.appendChild(a);
          list.appendChild(li);
        }
        words.appendChild(list);
      }
      store1();
      // What someone won stays until they close it: they may still have to read or copy it.
      if (!placed && !opts.preview && !prize && !(picks && picks.length))
        setTimeout(function () {
          close(true);
        }, 4000);
    }
    f.onsubmit = function (e) {
      e.preventDefault();
      err.hidden = true;
      var email = (mail.value || "").trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail(w("Enter a valid email address."));
      go.disabled = true;
      if (opts.preview) {
        var pick = wheel ? Math.floor(Math.random() * c.wheel.labels.length) : 0;
        if (wheel) prize = { index: pick, label: c.wheel.labels[pick], code: "SAMPLE-CODE" };
        if (quiz) picks = [{ name: w("Product {n}").replace("{n}", "1"), price: "", url: "https://example.com/" }, { name: w("Product {n}").replace("{n}", "2"), price: "", url: "https://example.com/" }];
        return more ? stepTwo("") : finish();
      }
      post({ form: form.id, side: side, email: email, first_name: name && !more ? name.value : undefined, v: visitor() || undefined, url: location.href, tz: zone, hp: trap.value, phone: tel && !more && tel.value ? tel.value : undefined, product: kind === "stock" ? opts.product || undefined : undefined, answers: quiz ? answers : undefined }, function (j) {
        prize = j.prize || null;
        picks = j.picks || null;
        if (more) stepTwo(j.ticket || "");
        else finish();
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
    if (kind === "popup" && !quiz)
      try {
        mail.focus();
      } catch (e) {}
    if (!opts.preview) send({ kind: "form_view", url: location.href, form: form.id, side: side });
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
  // Whether this visitor is one the form is for. The cart is looked at apart: the shop has to be asked.
  function isFor(form) {
    var who = (form.trigger || {}).who || {};
    if (who.visitor) {
      var day = consent && store("im_day");
      if ((who.visitor === "returning") !== !!(day && day !== today())) return false;
    }
    if (who.device && (who.device === "phone") !== window.innerWidth < 768) return false;
    if (who.source && (visit("im_src") || "") !== String(who.source).toLowerCase()) return false;
    if (who.zones && who.zones.indexOf(zone) < 0) return false;
    return pageMatches((form.trigger || {}).pages);
  }
  function rested(form) {
    var seen = store("im_f_" + form.id);
    return !seen || Date.now() - Number(seen) >= ((form.trigger || {}).againAfterDays || 0) * 86400000;
  }
  function cartFits(form) {
    var who = (form.trigger || {}).who || {};
    if (who.cartMin === undefined && who.cartMax === undefined) return Promise.resolve(true);
    return cartTotal().then(function (n) {
      return n !== null && (who.cartMin === undefined || n >= who.cartMin) && (who.cartMax === undefined || n <= who.cartMax);
    });
  }
  function arm(form) {
    var t = form.trigger || {};
    var fired = false;
    function fire() {
      if (fired || showing) return;
      fired = true;
      // The cart or the page may have changed since: only who it is for still sees it.
      cartAsked = null;
      cartFits(form).then(function (fits) {
        if (showing) fired = false;
        else if (fits && isFor(form)) render(form, null, {});
        else {
          armed = false;
          armForms();
        }
      }).catch(noop);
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
    armForms();
    for (var i = 0; i < forms.length; i++) {
      var form = forms[i];
      if (form.kind === "embedded") {
        var spots = doc.querySelectorAll('[data-inboxmill-form="' + form.id + '"]');
        for (var j = 0; j < spots.length; j++) {
          if (spots[j].getAttribute("data-inboxmill-done")) continue;
          spots[j].setAttribute("data-inboxmill-done", "1");
          render(form, spots[j], {});
        }
      }
    }
  }
  // One at a time: the oldest live form that may show on this page. A form that was closed lately may leave its tab.
  var armed = false;
  var looking = 0;
  function armForms() {
    if (armed || !forms) return;
    var mine = ++looking;
    var able = [];
    for (var i = 0; i < forms.length; i++) {
      var k = forms[i].kind;
      if (k !== "embedded" && k !== "stock" && store("im_f_" + forms[i].id) !== "done" && isFor(forms[i])) able.push(forms[i]);
    }
    var next = function (n) {
      if (n >= able.length || armed || mine !== looking) return;
      var form = able[n];
      cartFits(form)
        .then(function (fits) {
          if (armed || mine !== looking) return;
          if (fits && rested(form)) {
            armed = true;
            return arm(form);
          }
          var c = (form.contentB && sideOf(form) === "b" ? form.contentB : form.content) || {};
          if (fits && c.teaser) showTab(form, c.teaser, c.accent, {});
          next(n + 1);
        })
        .catch(noop);
    };
    next(0);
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

  // ---- reviews ----
  // Fills data-inboxmill-stars and data-inboxmill-reviews with what customers wrote about the product of the page, or the one
  // data-product names. Asks the server only when such a place is there, and tells it nothing about the visitor.
  // The look is the page's own: its font and its colour of text.
  var REVIEW_CSS =
    ":host{display:block}" +
    "*{box-sizing:border-box}" +
    ".s{position:relative;display:inline-block;font-size:1.15em;line-height:1;letter-spacing:1px;color:#c9ced8;white-space:nowrap;vertical-align:-.05em}" +
    ".s i{position:absolute;left:0;top:0;overflow:hidden;font-style:normal;color:#e8a317}" +
    ".sum{display:inline-flex;align-items:center;gap:.5em;padding:0;font:inherit;color:inherit;background:none;border:0;text-align:left}" +
    "button.sum,.more{cursor:pointer}" +
    "button:focus-visible,a:focus-visible{outline:3px solid currentColor;outline-offset:2px}" +
    "ul{list-style:none;margin:1em 0 0;padding:0}" +
    "li{padding:1.1em 0;border-top:1px solid rgba(128,128,128,.3)}" +
    "p{margin:.35em 0 0;white-space:pre-line;overflow-wrap:anywhere}" +
    ".t{font-weight:700}" +
    ".by{font-size:.87em;opacity:.75}" +
    ".pics{display:flex;flex-wrap:wrap;gap:8px;margin-top:.6em}" +
    ".pics img{display:block;width:84px;height:84px;object-fit:cover;border-radius:8px}" +
    ".re{margin-top:.7em;padding:.1em 0 .1em .9em;border-left:3px solid rgba(128,128,128,.4)}" +
    ".more{margin-top:.6em;padding:.6em 1.1em;font:inherit;color:inherit;background:none;border:1px solid currentColor;border-radius:8px}";
  var asked = {};
  function starRow(value, label) {
    var s = el("span", "s", "\u2605\u2605\u2605\u2605\u2605");
    var on = el("i", "", "\u2605\u2605\u2605\u2605\u2605");
    on.style.width = Math.max(0, Math.min(100, value * 20)) + "%";
    s.appendChild(on);
    s.setAttribute("role", "img");
    s.setAttribute("aria-label", label);
    return s;
  }
  // Which product a place is about, as the address to ask.
  function aboutOf(spot) {
    var named = spot.getAttribute("data-product");
    var p = named ? (/^https?:/i.test(named) ? { url: named } : { id: named }) : shownAt === location.pathname && shownProduct ? shownProduct : {};
    var url = p.url || (named ? "" : location.href);
    var parts = [];
    if (p.id) parts.push("id=" + encodeURIComponent(p.id));
    if (url) parts.push("url=" + encodeURIComponent(String(url).split("#")[0].split("?")[0]));
    if (p.name) parts.push("name=" + encodeURIComponent(p.name));
    return BASE + "/reviews?" + parts.join("&");
  }
  function askReviews(about, page) {
    var key = about + "&page=" + page;
    if (!asked[key])
      asked[key] = fetch(key, { mode: "cors", credentials: "omit" })
        .then(function (r) {
          return r.json();
        })
        .catch(function (e) {
          // Not remembered: a second click asks again.
          delete asked[key];
          throw e;
        });
    return asked[key];
  }
  function oneReview(r, words) {
    var li = el("li");
    li.appendChild(starRow(r.rating, r.label));
    if (r.title) li.appendChild(el("p", "t", r.title));
    if (r.text) li.appendChild(el("p", "", r.text));
    if (r.photos.length) {
      var pics = el("div", "pics");
      for (var i = 0; i < r.photos.length; i++) {
        var a = el("a");
        a.href = r.photos[i];
        a.target = "_blank";
        a.rel = "noopener";
        var img = el("img");
        img.src = r.photos[i];
        img.alt = r.author;
        img.loading = "lazy";
        a.appendChild(img);
        pics.appendChild(a);
      }
      li.appendChild(pics);
    }
    li.appendChild(el("p", "by", r.author + ", " + r.date + " \u00b7 " + words.verified));
    if (r.reply) {
      var re = el("div", "re");
      re.appendChild(el("p", "by", words.answer));
      re.appendChild(el("p", "", r.reply));
      li.appendChild(re);
    }
    return li;
  }
  function drawReviews(spot, got, about, whole) {
    spot.textContent = "";
    if (!got || !got.count) return;
    var host = el("div");
    var root = host.attachShadow ? host.attachShadow({ mode: "open" }) : host;
    var style = el("style");
    style.textContent = REVIEW_CSS;
    root.appendChild(style);
    var list = doc.querySelector("[data-inboxmill-reviews]");
    var jump = !whole && list && !spot.getAttribute("data-product");
    var sum = el(jump ? "button" : "div", "sum");
    if (jump) {
      sum.type = "button";
      sum.onclick = function () {
        list.scrollIntoView({ behavior: still ? "auto" : "smooth" });
      };
    }
    sum.appendChild(starRow(got.average, got.words.label));
    sum.appendChild(el("span", "", got.words.average + " (" + got.words.count + ")"));
    root.appendChild(sum);
    if (whole) {
      var ul = el("ul");
      var page = 1;
      var add = function (part) {
        for (var i = 0; i < part.reviews.length; i++) ul.appendChild(oneReview(part.reviews[i], part.words));
        more.style.display = part.more ? "" : "none";
      };
      var more = el("button", "more", got.words.more);
      more.type = "button";
      more.onclick = function () {
        more.disabled = true;
        askReviews(about, page + 1)
          .then(function (next) {
            page++;
            if (next && next.reviews) add(next);
            else more.style.display = "none";
          })
          .catch(noop)
          .then(function () {
            more.disabled = false;
          });
      };
      add(got);
      root.appendChild(ul);
      root.appendChild(more);
    }
    spot.appendChild(host);
  }
  // The same for search engines, unless the page has a rating already.
  function tellSearch(got) {
    var old = doc.querySelector("script[data-inboxmill-ld]");
    if (old) old.parentNode.removeChild(old);
    if (!got || !got.count || doc.querySelector('[itemprop="aggregateRating"]')) return;
    var nodes = doc.querySelectorAll('script[type="application/ld+json"]');
    for (var i = 0; i < nodes.length; i++) if (/"aggregateRating"/.test(nodes[i].textContent || "")) return;
    var here = shownAt === location.pathname ? shownProduct : null;
    var name = (pageNode && pageNode.name) || (here && here.name) || doc.title;
    var node = {
      "@context": "https://schema.org",
      "@type": "Product",
      name: name,
      aggregateRating: { "@type": "AggregateRating", ratingValue: got.average, reviewCount: got.count, bestRating: 5, worstRating: 1 },
      review: got.reviews.map(function (r) {
        var one = { "@type": "Review", reviewRating: { "@type": "Rating", ratingValue: r.rating, bestRating: 5, worstRating: 1 }, author: { "@type": "Person", name: r.author }, datePublished: r.day };
        if (r.title) one.name = r.title;
        if (r.text) one.reviewBody = r.text;
        return one;
      })
    };
    // The same id as the page's own product: search engines read the two as one.
    if (pageNode && pageNode["@id"]) node["@id"] = pageNode["@id"];
    var s = el("script");
    s.type = "application/ld+json";
    s.setAttribute("data-inboxmill-ld", "");
    s.textContent = JSON.stringify(node);
    doc.head.appendChild(s);
  }
  function placeReviews() {
    try {
      var spots = doc.querySelectorAll("[data-inboxmill-stars],[data-inboxmill-reviews]");
      var told = false;
      var each = function (spot) {
        var about = aboutOf(spot);
        var whole = spot.hasAttribute("data-inboxmill-reviews");
        // Stars in a list of products say nothing about the page itself.
        var ours = !told && (whole || !spot.getAttribute("data-product"));
        if (ours) told = true;
        if (spot.getAttribute("data-inboxmill-done") === about) return;
        spot.setAttribute("data-inboxmill-done", about);
        askReviews(about, 1)
          .then(function (got) {
            // The page moved on to another product meanwhile.
            if (spot.getAttribute("data-inboxmill-done") !== about) return;
            drawReviews(spot, got, about, whole);
            if (ours) tellSearch(got);
          })
          .catch(noop);
      };
      for (var i = 0; i < spots.length && i < 60; i++) each(spots[i]);
      if (!spots.length) tellSearch(null);
    } catch (e) {}
  }

  // ---- product picks ----
  // Fills data-inboxmill-picks ("for_you", "viewed", "best_sellers" or "newest") with products. One question for all places of a page.
  // Without consent the server hears only which page this is.
  var PICK_CSS =
    ":host{display:block}" +
    "*{box-sizing:border-box}" +
    "h2{margin:0 0 .8em;font-size:1.35em;line-height:1.25}" +
    "ul{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:20px 16px;margin:0;padding:0;list-style:none}" +
    "a{display:block;color:inherit;text-decoration:none;line-height:1.35}" +
    "a:hover .n{text-decoration:underline}" +
    "a:focus-visible{outline:3px solid currentColor;outline-offset:3px;border-radius:8px}" +
    ".i{display:block;aspect-ratio:1;margin:0 0 .6em;border-radius:8px;overflow:hidden;background:rgba(128,128,128,.12)}" +
    "img{display:block;width:100%;height:100%;object-fit:cover}" +
    ".n{display:block;overflow-wrap:anywhere}" +
    ".p{display:block;margin-top:.2em;opacity:.75}";
  var PICK_TITLE = { for_you: "Picked for you", viewed: "You looked at lately", best_sellers: "Best sellers", newest: "New in the shop" };
  var pickCall = 0;
  function placePicks() {
    try {
      var all = doc.querySelectorAll("[data-inboxmill-picks]");
      var spots = [];
      var places = [];
      for (var i = 0; i < all.length && spots.length < 6; i++) {
        var source = all[i].getAttribute("data-inboxmill-picks") || "for_you";
        if (!Object.prototype.hasOwnProperty.call(PICK_TITLE, source)) continue;
        spots.push(all[i]);
        places.push({ source: source, max: Math.max(1, Math.min(12, parseInt(all[i].getAttribute("data-max"), 10) || 4)) });
      }
      if (!spots.length) return;
      var mine = ++pickCall;
      var here = shownAt === location.pathname && shownProduct ? shownProduct : { name: doc.title, url: location.href };
      fetch(BASE + "/picks", { method: "POST", body: JSON.stringify({ v: visitor() || undefined, url: location.href, about: here, places: places }), mode: "cors", credentials: "omit" })
        .then(function (r) {
          return r.json();
        })
        .then(function (got) {
          if (mine !== pickCall || !got || !got.places) return;
          for (var i = 0; i < spots.length; i++) drawPicks(spots[i], places[i].source, got.places[i] || []);
        })
        .catch(noop);
    } catch (e) {}
  }
  function drawPicks(spot, source, list) {
    spot.textContent = "";
    if (!list.length) return;
    var host = el("div");
    var root = host.attachShadow ? host.attachShadow({ mode: "open" }) : host;
    var style = el("style");
    style.textContent = PICK_CSS;
    root.appendChild(style);
    var title = spot.hasAttribute("data-title") ? spot.getAttribute("data-title") : w(PICK_TITLE[source]);
    if (title) root.appendChild(el("h2", "", title));
    var ul = el("ul");
    for (var i = 0; i < list.length; i++) {
      if (!/^https?:/i.test(list[i].url || "")) continue;
      var li = el("li");
      var a = el("a");
      a.href = list[i].url;
      var box = el("span", "i");
      var img = picture(list[i].image);
      if (img) box.appendChild(img);
      a.appendChild(box);
      a.appendChild(el("span", "n", list[i].name));
      if (list[i].price) a.appendChild(el("span", "p", list[i].price));
      li.appendChild(a);
      ul.appendChild(li);
    }
    root.appendChild(ul);
    spot.appendChild(host);
  }

  // ---- wish list ----
  // Fills data-inboxmill-wish with a button for the product of the page, or the one data-product names. With consent the list is
  // kept on the server, else only in this browser until consent comes: pressing a heart is not a yes to being remembered.
  var WISH_CSS =
    ":host{display:inline-block}" +
    "button{display:inline-flex;align-items:center;gap:.5em;margin:0;padding:.55em .9em;font:inherit;line-height:1.2;color:inherit;background:none;border:1px solid rgba(128,128,128,.5);border-radius:8px;cursor:pointer}" +
    "button.i{padding:.55em;border-color:transparent;border-radius:50%}" +
    "button:hover{border-color:currentColor}" +
    "button:focus-visible{outline:3px solid currentColor;outline-offset:2px}" +
    "svg{display:block;width:1.25em;height:1.25em;fill:none;stroke:currentColor;stroke-width:2;stroke-linejoin:round}" +
    "button.on svg{fill:#d6336c;stroke:#d6336c}";
  var wishes = {};
  var hearts = [];
  var wishCall = 0;
  var wishLine = Promise.resolve();
  function localWishes(list) {
    if (list) return store("im_w", JSON.stringify(list));
    try {
      var l = JSON.parse(store("im_w") || "[]");
      return Array.isArray(l) ? l.slice(0, 200) : [];
    } catch (e) {
      return [];
    }
  }
  function setWishes(list) {
    wishes = {};
    for (var i = 0; i < list.length; i++) wishes[list[i]] = true;
    for (var j = 0; j < hearts.length; j++) hearts[j]();
  }
  // The list in an answer counts only if nothing was asked since: two quick presses must not undo each other.
  function callWishes(body) {
    var mine = ++wishCall;
    body.url = location.href;
    body.v = visitor() || undefined;
    // One after the other, so the server does them in the order they were pressed.
    var call = wishLine.then(function () {
      return fetch(BASE + "/wishlist", { method: "POST", body: JSON.stringify(body), mode: "cors", credentials: "omit", keepalive: true });
    });
    wishLine = call.catch(noop);
    return call
      .then(function (r) {
        return r.json();
      })
      .then(function (got) {
        if (got) got.late = mine !== wishCall;
        return got;
      });
  }
  // What was chosen before consent goes to the server once there is consent. "ask": read the list even with nothing to hand over.
  function handOver(ask) {
    var held = visitor() ? localWishes() : [];
    if (!held.length && !(ask && visitor())) return Promise.resolve();
    return callWishes({ add: held }).then(function (got) {
      if (!got || !got.items) return;
      if (held.length) localWishes([]);
      if (!got.late) setWishes(got.items);
    });
  }
  function drawWish(spot, id) {
    spot.textContent = "";
    var host = el("span");
    var root = host.attachShadow ? host.attachShadow({ mode: "open" }) : host;
    var style = el("style");
    style.textContent = WISH_CSS;
    root.appendChild(style);
    var icon = spot.getAttribute("data-inboxmill-wish") === "icon";
    var b = el("button");
    b.type = "button";
    var NS = "http://www.w3.org/2000/svg";
    var svg = doc.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    var path = doc.createElementNS(NS, "path");
    path.setAttribute("d", "M12 20.5S3.5 15.6 3.5 9.3A4.8 4.8 0 0 1 12 6.2a4.8 4.8 0 0 1 8.5 3.1c0 6.3-8.5 11.2-8.5 11.2z");
    svg.appendChild(path);
    b.appendChild(svg);
    var text = el("span");
    if (!icon) b.appendChild(text);
    var paint = function () {
      var on = !!wishes[id];
      var say = w(on ? "On your wish list" : "Add to wish list");
      b.className = (icon ? "i" : "") + (on ? " on" : "");
      text.textContent = say;
      if (icon) {
        b.title = say;
        b.setAttribute("aria-label", say);
      }
    };
    var setOne = function (on) {
      if (on) wishes[id] = true;
      else delete wishes[id];
      for (var i = 0; i < hearts.length; i++) hearts[i]();
    };
    b.onclick = function () {
      var on = !wishes[id];
      setOne(on);
      if (!visitor()) return localWishes(Object.keys(wishes));
      callWishes(on ? { add: [id] } : { remove: [id] })
        .then(function (got) {
          if (!got || !got.items) throw new Error("no");
          if (!got.late) setWishes(got.items);
        })
        .catch(function () {
          setOne(!on);
        });
    };
    paint();
    hearts.push(paint);
    root.appendChild(b);
    spot.appendChild(host);
  }
  function placeWishes() {
    try {
      var spots = doc.querySelectorAll("[data-inboxmill-wish]");
      var fresh = [];
      for (var i = 0; i < spots.length && i < 200; i++) {
        var named = spots[i].getAttribute("data-product");
        var p = named ? (/^https?:/i.test(named) ? { url: named } : { id: named }) : shownAt === location.pathname && shownProduct ? { id: shownProduct.id, name: shownProduct.name, url: shownProduct.url } : { url: location.href };
        var key = JSON.stringify(p);
        if (spots[i].getAttribute("data-inboxmill-done") === key) continue;
        spots[i].setAttribute("data-inboxmill-done", key);
        spots[i].textContent = "";
        fresh.push({ spot: spots[i], product: p, key: key });
      }
      if (!fresh.length) return;
      var part = function (some) {
        callWishes({
          ask: some.map(function (x) {
            return x.product;
          })
        })
          .then(function (got) {
            if (!got || !got.on) return;
            if (!got.items) setWishes(localWishes());
            else if (!got.late) setWishes(got.items);
            for (var i = 0; i < some.length; i++) if (got.known[i] && some[i].spot.getAttribute("data-inboxmill-done") === some[i].key) drawWish(some[i].spot, got.known[i]);
          })
          .catch(noop);
      };
      handOver()
        .catch(noop)
        .then(function () {
          // A few at a time: the server takes only small requests.
          for (var i = 0; i < fresh.length; i += 20) part(fresh.slice(i, i + 20));
        });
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
          if (doc.querySelector("[data-inboxmill-wish]")) handOver(true).catch(noop);
          // A form for people who were here before can know it only now.
          visitor();
          armForms();
          placePicks();
        } else {
          waiting = [];
          vid = null;
          writeCookie("", 0);
          store("im_day", "");
          placePicks();
        }
      } else if (what === "page") {
        lastProduct = "";
        pageView();
        armForms();
        findProduct();
        placeReviews();
        placeWishes();
        placePicks();
      } else if (what === "product") {
        sendProduct(c[1]);
        placeReviews();
        placeWishes();
        placePicks();
      }
      else if (what === "cart") sendCart(c[1]);
      else if (what === "uncart") sendUncart(c[1]);
      else if (what === "cart_total") {
        cartTold = typeof c[1] === "number" && isFinite(c[1]) ? c[1] : null;
        armForms();
      }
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
    placeReviews();
    placeWishes();
    placePicks();
    watchCart();
    loadForms();
  }
  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", start);
  else start();
`;

/**
 * The script's built-in words, in English. The server sends the translations that differ (see `scriptWords`);
 * whatever the owner typed into a form is shown as it is.
 */
export const SCRIPT_WORDS = [
  m("Close"),
  m("First name"),
  m("Email address"),
  m("Phone number (optional)"),
  m("Phone, with country code (optional)"),
  m("Subscribe"),
  m("One more thing"),
  m("Finish"),
  m("Skip"),
  m("Something went wrong. Try again."),
  m("Signup"),
  m("Thank you."),
  m("You won: {prize}"),
  m("Your spin: {prize}"),
  m("Use this code at the checkout. Copy it now: it is not shown again."),
  m("Enter a valid email address."),
  m("Add to wish list"),
  m("On your wish list"),
  m("Scratch here"),
  m("Scratch the card to see your prize"),
  m("Show my prize"),
  m("Choose a box"),
  m("Box {n}"),
  m("Question {n} of {all}"),
  m("Your answer is ready. Where can we write to you?"),
  m("Back"),
  m("Picked for you"),
  m("Product {n}"),
  m("You looked at lately"),
  m("Best sellers"),
  m("New in the shop"),
];

/** The translations of the built-in words in the reader's language. Only those that differ from the English, so English sends none. */
export function scriptWords(t: T): Record<string, string> {
  const out: Record<string, string> = {};
  for (const english of SCRIPT_WORDS) {
    // "{prize}", "{n}" and "{all}" stay placeholders: the script fills them in.
    const said = t(english, { prize: "{prize}", n: "{n}", all: "{all}" });
    if (said !== english) out[english] = said;
  }
  return out;
}

/**
 * The script text. `base` is where the app's public site endpoints live, for example https://mail.example.com/api/site.
 * `words`: the built-in words translated (from `scriptWords`); English is used for any not given.
 */
export function siteScript(base: string, words: Record<string, string> = {}): string {
  // "<" is escaped so the words can never close a <script> tag around them.
  const dict = JSON.stringify(words).replace(/</g, "\\u003c");
  return `(function(){"use strict";try{var BASE=${JSON.stringify(base)};var WORDS=${dict};(function(){${BODY}})();}catch(e){}})();`;
}
