/* fanshow.js — presentation mode for fanart.html
 *
 *   fanart.html?mode=show                 slideshow, transparent background
 *   fanart.html?mode=show&artist=true     also shows the artist name under each piece
 *   &hold=8                               seconds each piece stays (default 6)
 *   &fx=dead,slice                        only use these transitions
 *
 * Transitions: slice, pixel, dead, crt, vhs, static, block, chroma
 * Keys: Right arrow / Space = skip to next
 */
(function () {
  'use strict';
  var qs = new URLSearchParams(location.search);
  if (qs.get('mode') !== 'show') return;

  var P = {
    hold: Math.max(2, parseFloat(qs.get('hold')) || 6) * 1000,
    fx: (qs.get('fx') || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean),
    artist: qs.get('artist') === 'true' || qs.get('artist') === '1'
  };

  /* ---------- page takeover (runs immediately so nothing flashes) ---------- */
  document.documentElement.classList.add('fa_show');
  var css = document.createElement('style');
  css.textContent =
    'html.fa_show,html.fa_show body{background:transparent!important;overflow:hidden!important;cursor:none!important}' +
    'html.fa_show body::before,html.fa_show body::after{display:none!important}' +
    'html.fa_show body>*:not(#fs_root){display:none!important}' +
    '#fs_root{position:fixed;inset:0;z-index:2147483000;pointer-events:none;background:transparent}' +
    '#fs_cv{position:absolute;inset:0;width:100%;height:100%}' +
    '#fs_cap{position:absolute;left:0;right:0;bottom:2.4vh;text-align:center;padding:0 4vw;' +
    'font-family:var(--mono,ui-monospace,monospace);font-size:clamp(13px,1.8vw,24px);letter-spacing:1px;color:#fff;' +
    'text-shadow:2px 2px 0 #000,0 0 10px #000;opacity:0;transition:opacity .25s}';
  document.head.appendChild(css);

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  /* ---------- helpers ---------- */
  var rn = Math.random;
  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
  function seg(t, a, b) { return clamp((t - a) / (b - a), 0, 1); }
  function ease(x) { return x * x * (3 - 2 * x); }
  function rng(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hash(a, b, c) {
    var h = (Math.imul(a, 374761393) + Math.imul(b, 668265263) + Math.imul(c, 2147483647)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }
  function seedInit() { return { s: (rn() * 1e9) | 0 }; }
  function mk(w, h) { var c = document.createElement('canvas'); c.width = w; c.height = h; return c; }

  function boot() {
    var root = document.createElement('div');
    root.id = 'fs_root';
    root.innerHTML = '<canvas id="fs_cv"></canvas><div id="fs_cap"></div>';
    document.body.appendChild(root);
    var cv = root.firstChild, cap = root.lastChild, cx = cv.getContext('2d');

    var W, H, dpr, R, GRID;
    var items = [], seen = {}, queue = [];
    var curItem = null, trans = null, nextAt = 0, busy = false, lastFx = '';
    var mic = { until: 0, next: 0, seed: 0 };
    var stats = { tiles: 0 };
    var dbg = null;
    if (qs.get('debug') === 'true') {
      dbg = document.createElement('div');
      dbg.style.cssText = 'position:absolute;left:8px;top:8px;max-width:90vw;font:12px/1.4 monospace;color:#0f0;background:rgba(0,0,0,.75);padding:6px 8px;white-space:pre-wrap';
      root.appendChild(dbg);
    }

    var sm = mk(1, 1), smx = sm.getContext('2d');
    var tc = mk(1, 1), tcx = tc.getContext('2d');
    var nz = mk(96, 54), nzx = nz.getContext('2d'), nzd = nzx.createImageData(96, 54);

    /* ---------- sizing / sprites ---------- */
    function size() {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = cv.width = Math.round(innerWidth * dpr);
      H = cv.height = Math.round(innerHeight * dpr);
      var px = W * 0.05, pt = H * 0.05, pb = P.artist ? H * 0.12 : H * 0.05;
      R = { x: px, y: pt, w: W - px * 2, h: H - pt - pb };
      GRID = Math.max(8, Math.round(24 * dpr));
      for (var i = 0; i < items.length; i++) items[i].sp = null;
    }

    function sprite(it) {
      if (it.sp) return it.sp;
      var iw = it.img.naturalWidth, ih = it.img.naturalHeight,
          s = Math.min(R.w / iw, R.h / ih, 3),
          w = Math.max(2, Math.round(iw * s)), h = Math.max(2, Math.round(ih * s)), c = mk(w, h);
      c.getContext('2d').drawImage(it.img, 0, 0, w, h);
      return (it.sp = { c: c, w: w, h: h, x: Math.round(R.x + (R.w - w) / 2), y: Math.round(R.y + (R.h - h) / 2), t: {} });
    }

    // single-channel copy of a sprite (used for RGB splitting)
    function tint(sp, col) {
      if (sp.t[col]) return sp.t[col];
      var c = mk(sp.w, sp.h), g = c.getContext('2d');
      g.drawImage(sp.c, 0, 0);
      g.globalCompositeOperation = 'multiply';
      g.fillStyle = col;
      g.fillRect(0, 0, sp.w, sp.h);
      g.globalCompositeOperation = 'destination-in';
      g.drawImage(sp.c, 0, 0);
      return (sp.t[col] = c);
    }

    function full(sp) { cx.drawImage(sp.c, sp.x, sp.y); }

    // draw a horizontal strip of a sprite, optionally shifted + RGB split
    function band(sp, sy, sh, off, spl, dy) {
      sy = sy | 0;
      if (sy >= sp.h || sy < 0) return;
      sh = Math.max(1, Math.min(sh | 0, sp.h - sy));
      var y = sp.y + sy + (dy || 0);
      if (spl > 0.5) {
        cx.globalCompositeOperation = 'lighter';
        cx.drawImage(tint(sp, '#f00'), 0, sy, sp.w, sh, sp.x + off - spl, y, sp.w, sh);
        cx.drawImage(tint(sp, '#0f0'), 0, sy, sp.w, sh, sp.x + off, y, sp.w, sh);
        cx.drawImage(tint(sp, '#00f'), 0, sy, sp.w, sh, sp.x + off + spl, y, sp.w, sh);
        cx.globalCompositeOperation = 'source-over';
      } else {
        cx.drawImage(sp.c, 0, sy, sp.w, sh, sp.x + off, y, sp.w, sh);
      }
    }

    function pixelDraw(sp, p, vis) {
      p = Math.max(1, p | 0);
      var sw = Math.max(1, Math.ceil(sp.w / p)), sh = Math.max(1, Math.ceil(sp.h / p));
      sm.width = sw; sm.height = sh;
      smx.drawImage(sp.c, 0, 0, sw, sh);
      tc.width = sp.w; tc.height = sp.h;
      tcx.imageSmoothingEnabled = false;
      tcx.drawImage(sm, 0, 0, sw, sh, 0, 0, sw * p, sh * p);
      if (vis) {
        for (var j = 0, gy = 0; gy < sp.h; j++, gy += GRID)
          for (var i = 0, gx = 0; gx < sp.w; i++, gx += GRID)
            if (!vis(i, j)) tcx.clearRect(gx, gy, GRID, GRID);
      }
      cx.drawImage(tc, sp.x, sp.y);
    }

    function noiseDraw(sp, a) {
      var d = nzd.data;
      for (var i = 0; i < d.length; i += 4) { var v = (rn() * 255) | 0; d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255; }
      nzx.putImageData(nzd, 0, 0);
      cx.save();
      cx.imageSmoothingEnabled = false;
      cx.globalCompositeOperation = 'source-atop';
      cx.globalAlpha = a;
      cx.drawImage(nz, sp.x, sp.y, sp.w, sp.h);
      cx.restore();
    }

    function microGlitch(sp, r) {
      full(sp);
      var n = 2 + ((r() * 4) | 0);
      for (var i = 0; i < n; i++) {
        var by = (r() * sp.h * 0.9) | 0, bh = Math.max(2, (r() * 0.06 + 0.01) * sp.h) | 0;
        cx.clearRect(sp.x - sp.w * 0.05, sp.y + by, sp.w * 1.1, bh);
        band(sp, by, bh, (r() - 0.5) * sp.w * 0.08, (2 + r() * 8) * dpr);
      }
    }

    /* ---------- transitions ---------- */
    var FX = {};

    // 1. horizontal slice tear + RGB split
    FX.slice = {
      dur: 1500, init: seedInit,
      draw: function (t, A, B, S) {
        var k = Math.sin(Math.PI * t), r = rng(S.s + Math.floor(t * 20)),
            pB = ease(seg(t, 0.25, 0.75)), hh = Math.max(A.h, B.h), y = 0;
        while (y < hh) {
          var bh = Math.max(3 * dpr, (0.01 + r() * 0.14) * hh) | 0,
              src = r() < pB ? B : A, big = r() < 0.15 + 0.7 * k;
          band(src, y, bh, big ? (r() - 0.5) * src.w * 0.45 * k : 0, big ? r() * 34 * dpr * k : 0);
          y += bh;
        }
      }
    };

    // 2. pixel decay: chunky pixelation while blocks drop out, then rebuild
    FX.pixel = {
      dur: 2000, init: seedInit,
      draw: function (t, A, B, S) {
        if (t < 0.5) {
          var u = t / 0.5, cut = clamp((u - 0.25) / 0.75, 0, 1);
          pixelDraw(A, 1 + u * u * u * 46 * dpr, function (i, j) { return hash(i, j, S.s) >= cut; });
        } else {
          var v = (t - 0.5) / 0.5, show = clamp(v / 0.75, 0, 1);
          pixelDraw(B, 1 + Math.pow(1 - v, 3) * 46 * dpr, function (i, j) { return hash(i, j, S.s + 7) < show; });
        }
      }
    };

    // 3. dying phone screen: one streak thickens, splits into many, screen dies
    FX.dead = {
      dur: 2800,
      init: function () {
        var cols = ['#00ff5a', '#18b8ff', '#ffffff', '#ff2fd0', '#7dff00'],
            m = 0.25 + rn() * 0.5, L = [{ x: m, b: 0, c: cols[(rn() * cols.length) | 0], g: 1 }];
        for (var i = 0; i < 18; i++)
          L.push({ x: clamp(m + (rn() - 0.5) * (0.12 + i * 0.06), 0.01, 0.99), b: 0.2 + rn() * 0.55, c: cols[(rn() * cols.length) | 0], g: 0.4 + rn() });
        return { s: (rn() * 1e9) | 0, L: L, c0: cols[(rn() * cols.length) | 0] };
      },
      draw: function (t, A, B, S) {
        var r = rng(S.s + Math.floor(t * 30));
        if (t < 0.72) {
          var u = t / 0.72, dim = ease(seg(u, 0.35, 1));
          cx.globalAlpha = 1 - 0.6 * dim * (0.6 + 0.4 * r());
          full(A);
          cx.globalAlpha = 1;
          cx.save();
          cx.beginPath(); cx.rect(A.x, A.y, A.w, A.h); cx.clip();
          var flood = 1 + Math.pow(seg(u, 0.86, 1), 2) * 60;
          for (var i = 0; i < S.L.length; i++) {
            var l = S.L[i];
            if (u < l.b) continue;
            var a = u - l.b,
                w = (i ? 1.5 : 2) * dpr + Math.pow(a, i ? 1.4 : 1.5) * A.w * (i ? 0.05 * l.g : 0.1);
            w *= flood;
            var x = A.x + l.x * A.w;
            cx.fillStyle = l.c; cx.fillRect(x - w / 2, A.y, w, A.h);
            cx.fillStyle = 'rgba(255,255,255,.85)'; cx.fillRect(x + w / 2, A.y, Math.max(1, w * 0.12), A.h);
          }
          cx.restore();
        } else if (t < 0.86) {
          var d = seg(t, 0.72, 0.86);
          cx.fillStyle = '#000'; cx.fillRect(A.x, A.y, A.w, A.h);
          cx.globalAlpha = (1 - d) * (0.4 + 0.6 * r());
          cx.fillStyle = S.c0; cx.fillRect(A.x + A.w * 0.5 - dpr, A.y, 2 * dpr, A.h);
          cx.globalAlpha = 1;
        } else {
          var f = seg(t, 0.86, 0.97);
          if (r() < f) { cx.globalAlpha = f >= 1 ? 1 : 0.55 + 0.45 * r(); full(B); cx.globalAlpha = 1; }
          else { cx.fillStyle = 'rgba(0,0,0,.9)'; cx.fillRect(B.x, B.y, B.w, B.h); }
        }
      }
    };

    // 4. old CRT TV switching off, new picture switching on
    FX.crt = {
      dur: 1700, init: seedInit,
      draw: function (t, A, B) {
        var line = 0.006;
        function spr(sp, sx, sy, glow) {
          var w = Math.max(1, sp.w * sx), h = Math.max(1, sp.h * sy),
              x = sp.x + (sp.w - w) / 2, y = sp.y + (sp.h - h) / 2;
          cx.drawImage(sp.c, x, y, w, h);
          if (glow > 0) {
            cx.globalCompositeOperation = 'source-atop';
            cx.globalAlpha = glow; cx.fillStyle = '#fff'; cx.fillRect(x, y, w, h);
            cx.globalAlpha = 1; cx.globalCompositeOperation = 'source-over';
          }
          if (sy < 0.06) {
            cx.shadowColor = '#fff'; cx.shadowBlur = 16 * dpr; cx.fillStyle = '#fff';
            cx.fillRect(x, sp.y + sp.h / 2 - 1.5 * dpr, w, 3 * dpr);
            cx.shadowBlur = 0;
          }
        }
        if (t < 0.3) { var e = ease(seg(t, 0, 0.3)); spr(A, 1, 1 - e * (1 - line), e * 0.7); }
        else if (t < 0.46) spr(A, 1 - ease(seg(t, 0.3, 0.46)), line, 0.7);
        else if (t < 0.56) {
          var d = 1 - seg(t, 0.46, 0.56);
          cx.globalAlpha = d; cx.fillStyle = '#fff'; cx.shadowColor = '#fff'; cx.shadowBlur = 20 * dpr;
          cx.beginPath(); cx.arc(A.x + A.w / 2, A.y + A.h / 2, 3 * dpr + 6 * dpr * d, 0, 6.3); cx.fill();
          cx.shadowBlur = 0; cx.globalAlpha = 1;
        }
        else if (t < 0.7) spr(B, ease(seg(t, 0.56, 0.7)), line, 0.7);
        else { var e2 = ease(seg(t, 0.7, 1)); spr(B, 1, line + (1 - line) * e2, (1 - e2) * 0.7); }
      }
    };

    // 5. VHS: wobble, tracking bar, vertical roll with black gap
    FX.vhs = {
      dur: 2400, init: seedInit,
      draw: function (t, A, B, S) {
        var k = Math.sin(Math.PI * t), r = rng(S.s + Math.floor(t * 24)),
            gap = R.h * 0.06, p = ease(seg(t, 0.35, 0.65)), Y = p * (R.h + gap),
            amp = 14 * k * dpr, bh = Math.round(6 * dpr), barH = R.h * 0.12,
            barY = R.y + ((0.1 + t * 1.3) % 1) * R.h;
        function vb(sp, yo) {
          for (var y = 0; y < sp.h; y += bh) {
            var dy = sp.y + y + yo;
            if (dy > R.y + R.h || dy + bh < R.y) continue;
            var inb = dy > barY && dy < barY + barH,
                off = Math.sin(y / (28 * dpr) + t * 20) * amp * 0.4 + (r() - 0.5) * amp * 0.5 +
                      (inb ? (r() - 0.5) * 90 * dpr * k : 0);
            band(sp, y, bh, off, (k * 5 + (inb ? 6 * k : 0)) * dpr, yo);
          }
        }
        cx.save();
        cx.beginPath(); cx.rect(R.x, R.y, R.w, R.h); cx.clip();
        if (p < 1) vb(A, Y);
        if (p > 0) vb(B, Y - (R.h + gap));
        if (p > 0 && p < 1) {
          var gy = B.y + Y - (R.h + gap) + B.h, gh = A.y + Y - gy;
          if (gh > 0) { cx.fillStyle = 'rgba(0,0,0,.85)'; cx.fillRect(R.x, gy, R.w, gh); }
        }
        cx.fillStyle = '#fff';
        for (var i = 0; i < 5; i++) {
          cx.globalAlpha = (0.1 + r() * 0.25) * Math.min(1, k * 2);
          cx.fillRect(R.x + r() * R.w * 0.6, barY + r() * barH, r() * R.w * 0.4, dpr * (1 + r() * 2));
        }
        cx.globalAlpha = 1;
        cx.restore();
      }
    };

    // 6. TV static: image tears and drowns in snow, then re-emerges
    FX.static = {
      dur: 1700, init: seedInit,
      draw: function (t, A, B, S) {
        var n = t < 0.5 ? A : B, a = t < 0.5 ? seg(t, 0, 0.5) : 1 - seg(t, 0.5, 1),
            r = rng(S.s + Math.floor(t * 30)), bh = Math.round(14 * dpr);
        a = Math.pow(a, 1.3);
        for (var y = 0; y < n.h; y += bh)
          band(n, y, bh, r() < 0.5 ? (r() - 0.5) * a * 50 * dpr : 0, 0);
        noiseDraw(n, Math.min(1, a * 1.2));
      }
    };

    // 7. datamosh: corrupted macroblocks swap in from the other frame
    FX.block = {
      dur: 1600, init: seedInit,
      draw: function (t, A, B, S) {
        var f = t < 0.5, base = f ? A : B, ov = f ? B : A,
            r = rng(S.s + Math.floor(t * 14)), q = 16 * dpr,
            n = Math.round(75 * Math.pow(Math.sin(Math.PI * t), 1.3));
        full(base);
        for (var i = 0; i < n; i++) {
          var bw = Math.max(q, Math.round((0.05 + r() * 0.22) * ov.w / q) * q),
              bh = Math.max(q, Math.round((0.04 + r() * 0.18) * ov.h / q) * q),
              sx = Math.round(r() * Math.max(0, ov.w - bw) / q) * q,
              sy = Math.round(r() * Math.max(0, ov.h - bh) / q) * q,
              dx = Math.round((r() - 0.5) * 0.2 * ov.w / q) * q,
              dy = Math.round((r() - 0.5) * 0.1 * ov.h / q) * q,
              cw = Math.min(bw, ov.w - sx), ch = Math.min(bh, ov.h - sy);
          if (cw <= 0 || ch <= 0) continue;
          if (r() < 0.1) {
            cx.globalAlpha = 0.8; cx.fillStyle = r() < 0.5 ? '#ff2fd0' : '#00ff5a';
            cx.fillRect(ov.x + sx + dx, ov.y + sy + dy, cw, ch); cx.globalAlpha = 1;
          } else cx.drawImage(ov.c, sx, sy, cw, ch, ov.x + sx + dx, ov.y + sy + dy, cw, ch);
        }
      }
    };

    // 8. chromatic burst: channels fly apart, white flash, snap to the next piece
    FX.chroma = {
      dur: 1400, init: seedInit,
      draw: function (t, A, B) {
        var sp = t < 0.5 ? A : B, u = t < 0.5 ? t / 0.5 : (1 - t) / 0.5;
        u = u * u;
        var s = 1 + 0.09 * u, d = 0.05 * u, j = (rn() - 0.5) * 30 * dpr * u;
        if (u < 0.003) full(sp);
        else {
          cx.globalCompositeOperation = 'lighter';
          var ch = [['#f00', s * (1 + d), -j], ['#0f0', s, 0], ['#00f', s * (1 - d), j]];
          for (var i = 0; i < 3; i++) {
            var w = sp.w * ch[i][1], h = sp.h * ch[i][1];
            cx.drawImage(tint(sp, ch[i][0]), sp.x + (sp.w - w) / 2 + ch[i][2], sp.y + (sp.h - h) / 2, w, h);
          }
          cx.globalCompositeOperation = 'source-over';
        }
        var f = Math.exp(-Math.pow((t - 0.5) / 0.06, 2));
        if (f > 0.01) {
          cx.globalCompositeOperation = 'source-atop';
          cx.globalAlpha = f; cx.fillStyle = '#fff'; cx.fillRect(0, 0, W, H);
          cx.globalAlpha = 1; cx.globalCompositeOperation = 'source-over';
        }
      }
    };

    function pickFx(first) {
      var names = Object.keys(FX);
      if (P.fx.length) { var f = names.filter(function (n) { return P.fx.indexOf(n) > -1; }); if (f.length) names = f; }
      if (first) {
        var ok = names.filter(function (n) { return ['slice', 'static', 'chroma', 'pixel', 'block'].indexOf(n) > -1; });
        if (ok.length) names = ok;
      }
      if (names.length > 1) names = names.filter(function (n) { return n !== lastFx; });
      lastFx = names[(rn() * names.length) | 0];
      return FX[lastFx];
    }

    /* ---------- gallery scraping ---------- */
    function collect() {
      var tiles = document.querySelectorAll('#fanart_gallery .fa_tile');
      for (var i = 0; i < tiles.length; i++) {
        var t = tiles[i], im = t.querySelector('img');
        if (!im) continue;
        var src = t.getAttribute('data-full') || t.getAttribute('data-src') ||
                  im.getAttribute('data-full') || im.getAttribute('data-src') ||
                  im.currentSrc || im.getAttribute('src');
        if (!src) continue;
        src = new URL(src, location.href).href;
        if (seen[src]) continue;
        seen[src] = 1;
        var ao = artistOf(t, im);
        items.push({ src: src, credit: ao.name, cands: ao.cands });
      }
      stats.tiles = tiles.length;
    }

    function clean(s) { return (s || '').replace(/\s+/g, ' ').trim(); }

    // artist name: data attribute > credit line > group heading above the tile > alt/title
    function artistOf(t, im) {
      var cands = [], gal = document.getElementById('fanart_gallery');
      function add(label, v) { v = clean(v); if (v) cands.push({ l: label, v: v }); }
      add('data', t.getAttribute('data-artist') || t.getAttribute('data-credit') ||
                  im.getAttribute('data-artist') || im.getAttribute('data-credit'));
      var c = t.querySelector('.fa_credit, figcaption, [class*="credit"], [class*="artist"]');
      add('credit', c ? c.textContent : '');
      add('alt', im.getAttribute('alt'));
      add('title', t.getAttribute('title') || im.getAttribute('title'));
      var found = false;
      for (var el = t; el && el !== gal && !found; el = el.parentElement) {
        for (var h = el.previousElementSibling; h; h = h.previousElementSibling) {
          if (h.classList && h.classList.contains('fa_ghead')) {
            var cl = h.cloneNode(true), cnt = cl.querySelector('.fa_gcount');
            if (cnt) cnt.remove();
            add('group', cl.textContent);
            found = true;
            break;
          }
        }
      }
      // skip generic labels like "1st fanart", "2nd fan art", "fanart #3"
      var generic = /^(\d+\s*(st|nd|rd|th)\b|#?\d+$)|fan\s*-?\s*arts?\b/i, pick = '';
      for (var i = 0; i < cands.length; i++) if (!generic.test(cands[i].v)) { pick = cands[i].v; break; }
      return { name: pick, cands: cands.map(function (x) { return x.l + '=' + x.v; }).join(' | ') };
    }

    function load(it) {
      if (it.p) return it.p;
      return (it.p = new Promise(function (res) {
        var im = new Image();
        im.onload = function () { it.img = im; res(true); };
        im.onerror = function () { res(false); };
        im.src = it.src;
      }));
    }

    /* ---------- playback ---------- */
    function nextItem() {
      if (!queue.length) {
        queue = items.slice().sort(function () { return rn() - 0.5; });
        if (items.length > 1 && queue[0] === curItem) queue.push(queue.shift());
      }
      return queue.shift();
    }

    function advance() {
      if (busy || trans || !items.length) return;
      busy = true;
      var it = nextItem();
      load(it).then(function (ok) {
        busy = false;
        if (!ok) {
          items.splice(items.indexOf(it), 1);
          queue = queue.filter(function (x) { return x !== it; });
          nextAt = 0;
          return;
        }
        start(it);
      });
    }

    function start(it) {
      var B = sprite(it),
          A = curItem ? sprite(curItem) : { c: mk(B.w, B.h), w: B.w, h: B.h, x: B.x, y: B.y, t: {} },
          fx = pickFx(!curItem);
      trans = { fx: fx, A: A, B: B, S: fx.init ? fx.init(A, B) : {}, t0: performance.now(), dur: fx.dur, Bi: it, sw: 0 };
      cap.style.opacity = 0;
    }

    function frame(ts) {
      requestAnimationFrame(frame);
      cx.setTransform(1, 0, 0, 1, 0, 0);
      cx.globalAlpha = 1; cx.globalCompositeOperation = 'source-over'; cx.imageSmoothingEnabled = true;
      cx.clearRect(0, 0, W, H);

      if (dbg) {
        var shown = trans ? trans.Bi : curItem;
        dbg.textContent = 'tiles: ' + stats.tiles + ' | images: ' + items.length + ' | artist=' + P.artist +
          '\nnow: ' + (shown ? shown.src.slice(-60) : '-') + '\nname: "' + (shown ? shown.credit : '') + '"\ncandidates: ' + (shown ? shown.cands : '');
      }

      if (trans) {
        var t = (ts - trans.t0) / trans.dur;
        if (t >= 1) {
          curItem = trans.Bi; trans = null;
          nextAt = ts + P.hold;
          mic.until = 0; mic.next = ts + 2500 + rn() * 3500;
          for (var i = 0; i < items.length; i++) {
            var x = items[i];
            if (x !== curItem) { x.sp = null; x.img = null; x.p = null; }
          }
        } else {
          if (!trans.sw && t >= 0.5) {
            trans.sw = 1;
            cap.textContent = P.artist ? trans.Bi.credit : '';
            cap.style.opacity = 1;
          }
          trans.fx.draw(Math.max(0, t), trans.A, trans.B, trans.S);
          cx.globalAlpha = 1; cx.globalCompositeOperation = 'source-over'; cx.shadowBlur = 0;
          return;
        }
      }

      if (curItem) {
        var sp = sprite(curItem);
        if (!mic.until && ts >= mic.next) { mic.until = ts + 120 + rn() * 120; mic.seed = (rn() * 1e9) | 0; }
        if (mic.until) {
          if (ts < mic.until) microGlitch(sp, rng(mic.seed + Math.floor(ts / 40)));
          else { mic.until = 0; mic.next = ts + 2500 + rn() * 3500; full(sp); }
        } else full(sp);
      }
      if (ts >= nextAt) advance();
    }

    /* ---------- go ---------- */
    size();
    var tmr;
    function sched() { clearTimeout(tmr); tmr = setTimeout(collect, 400); }
    var g = document.getElementById('fanart_gallery');
    if (g) new MutationObserver(sched).observe(g, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
    sched();
    setInterval(collect, 5000);

    var rt;
    addEventListener('resize', function () {
      clearTimeout(rt);
      rt = setTimeout(function () {
        if (trans) { curItem = trans.Bi; trans = null; }
        size();
      }, 200);
    });
    addEventListener('keydown', function (e) {
      if ((e.key === 'ArrowRight' || e.key === ' ') && !trans) nextAt = 0;
    });

    requestAnimationFrame(frame);
  }
})();
