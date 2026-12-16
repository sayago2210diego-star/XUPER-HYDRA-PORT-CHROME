"use strict";
var http = require("http"),
  https = require("https"),
  crypto = require("crypto"),
  urlmod = require("url"),
  tsIndexer = require("./ts-indexer"),
  dnsx = require("./dnsx"),
  upstream = require("./upstream"),
  MAX_TOKENS = 6,
  tokens = {},
  order = [],
  subtitleTokens = {},
  subtitleOrder = [],
  MAX_SUBTITLES = 12,
  server = null,
  port = 0,
  httpAgent = new http.Agent({
    keepAlive: !0,
    maxSockets: 4,
    keepAliveMsecs: 15e3,
  }),
  httpsAgent = new https.Agent({
    keepAlive: !0,
    maxSockets: 4,
    keepAliveMsecs: 15e3,
    rejectUnauthorized: !1,
  }),
  activeToken = null,
  activeUpstreams = [],
  TS_PACKET_BYTES = 188,
  HLS_SEGMENT_SECONDS = 10,
  /* Contadores de diagnóstico: permiten saber desde la app si los cortes son
     de red (errores/timeouts del CDN) o del reproductor (sin errores aquí). */
  stats = {
    reqs: 0,
    errors: 0,
    timeouts: 0,
    badStatus: 0,
    lastError: "",
    lastStatus: 0,
    lastAt: 0,
    /* Últimos manifiestos HLS vistos: segundos de ventana, tipo, ENDLIST,
       target duration y MEDIA-SEQUENCE. Diagnóstico de saltos en vivo. */
    hls: [],
    /* Últimos segmentos pedidos por el reproductor: hora, estado HTTP,
       bytes, tiempo de respuesta y error. Solo diagnóstico: permite saber si
       un congelamiento viene de un segmento que no llegó o llegó tarde.
       No altera la entrega ni el manifiesto. */
    seg: [],
  };

function destroyConnection(e) {
  if (e) {
    if (e.up) {
      try {
        e.up.unpipe();
      } catch (e) {}
      try {
        "function" == typeof e.up.destroy && e.up.destroy();
      } catch (e) {}
      try {
        e.up.socket && e.up.socket.destroy();
      } catch (e) {}
      e.up = null;
    }
    try {
      e.upstream && e.upstream.abort();
    } catch (e) {}
    try {
      e.upstream && e.upstream.socket && e.upstream.socket.destroy();
    } catch (e) {}
    try {
      e.res && !e.res.finished && e.res.destroy();
    } catch (e) {}
    ((e.upstream = null), (e.res = null), (e.req = null));
  }
}
function killActiveStreams() {
  for (; activeUpstreams.length > 0;) {
    destroyConnection(activeUpstreams.shift());
  }
}
function remember(e, t) {
  for (tokens[e] = t, order.push(e); order.length > MAX_TOKENS;) {
    var r = order.shift();
    r && delete tokens[r];
  }
}
function isCacheFlyIp(e) {
  return (
    !!e &&
    (/^66\.225\./.test(e) || /^205\.234\./.test(e) || /^167\.99\./.test(e))
  );
}
function resolveHostIp(e, t) {
  if (!e) return t("");
  if (e.resolvedIp && dnsx.isIpv4(e.resolvedIp)) return t(e.resolvedIp);
  var r = urlmod.parse(e.url || "").hostname;
  if (!r || dnsx.isIpv4(r)) return ((e.resolvedIp = r || ""), t(e.resolvedIp));
  var n = dnsx.cached(r);
  if (n && n.ips && n.ips.length)
    return ((e.resolvedIp = dnsx.dial(r, n.ips)), t(e.resolvedIp));
  dnsx.resolve(r, function (n, o) {
    (!n && o && o.ips && o.ips.length
      ? (e.resolvedIp = dnsx.dial(r, o.ips))
      : (e.resolvedIp = r),
      t(e.resolvedIp));
  });
}
function normalizeBackups(e) {
  var t = [];
  if (!Array.isArray(e)) return t;
  for (var r = 0; r < e.length; r++) {
    var n = e[r];
    n &&
      ("string" == typeof n
        ? t.push({ url: n, headers: null })
        : n.url && t.push({ url: n.url, headers: n.headers || null }));
  }
  return t;
}
function add(e, t, r, n, o, live, is247) {
  var s = crypto.randomBytes(12).toString("hex"),
    a = {
      url: e,
      backupUrls: normalizeBackups(o),
      backupIndex: 0,
      headers: t || {},
      duration: Number(r) || 0,
      contentLength: 0,
      lengthWaiters: null,
      resolvedIp: n || "",
      /* TV en vivo: sus segmentos se piden de nuevo cada pocos segundos y el
         CDN a veces cierra el socket justo al reutilizarlo (ECONNRESET). */
      isLive: !!live,
      is247: !!is247,
      manifestCount: 0,
      at: Date.now(),
    };
  remember(s, a);
  var i = urlmod.parse(e || "");
  if (i.hostname && !dnsx.isIpv4(i.hostname) && !a.resolvedIp) {
    var l = dnsx.cached(i.hostname);
    (l &&
      l.ips &&
      l.ips.length &&
      (a.resolvedIp = dnsx.dial(i.hostname, l.ips)),
      dnsx.resolve(i.hostname, function (e, t) {
        !e &&
          t &&
          t.ips &&
          t.ips.length &&
          (a.resolvedIp = dnsx.dial(i.hostname, t.ips));
      }));
  }
  return s;
}
function addSubtitle(e) {
  var t = crypto.randomBytes(12).toString("hex");
  for (
    subtitleTokens[t] = { url: e, at: Date.now() }, subtitleOrder.push(t);
    subtitleOrder.length > MAX_SUBTITLES;
  ) {
    var r = subtitleOrder.shift();
    r && delete subtitleTokens[r];
  }
  return baseUrl() + "/sub/" + t + ".srt";
}
function sendSubtitle(e, t, r) {
  resolveHostIp(r, function (e) {
    var n = urlmod.parse(r.url || ""),
      o = "https:" === n.protocol,
      s = n.hostname,
      a = e || s,
      i = o ? 443 : 80,
      l = n.port || i,
      u = {
        hostname: a,
        host: a,
        servername: s,
        rejectUnauthorized: !1,
        port: l,
        path: n.path,
        method: "GET",
        headers: {
          "User-Agent": "Ranger/4.9.4-17294ac0",
          Accept: "*/*",
          Host: n.host || s + (l !== i ? ":" + l : ""),
        },
        agent: upstream.agentFor(o, a, l) || (o ? httpsAgent : httpAgent),
      },
      c = !1,
      p = (o ? https : http).request(u, function (e) {
        var r = [];
        (e.on("data", function (e) {
          r.push(e);
        }),
          e.on("end", function () {
            if (!c) {
              var n = Buffer.concat(r),
                o = e.statusCode >= 200 && e.statusCode < 300;
              (t.writeHead(o ? 200 : 502, {
                "Content-Type": "text/plain; charset=utf-8",
                "Content-Length": n.length,
                "Access-Control-Allow-Origin": "*",
                "Cache-Control": "private, max-age=300",
              }),
                t.end(n));
            }
          }));
      });
    (p.setTimeout(2e4, function () {
      try {
        p.abort();
      } catch (e) {}
    }),
      p.on("error", function () {
        if (!c) {
          c = !0;
          try {
            (t.writeHead(502, {
              "Content-Type": "text/plain",
              "Access-Control-Allow-Origin": "*",
            }),
              t.end("subtitle upstream error"));
          } catch (e) {}
        }
      }),
      p.end());
  });
}
function isCacheFlyHost(e, t) {
  return (
    !!isCacheFlyIp(t) ||
    /swzablvpm|kyalbhxgw|m3x8o50te|qnrgmzpcw|faolmbghu/i.test(String(e || ""))
  );
}
function mediaRequest(e, t, r, n) {
  var o = urlmod.parse(e.url || ""),
    s = o.hostname,
    a = n || e.resolvedIp;
  if (!a && s) {
    var i = dnsx.cached(s);
    i &&
      i.ips &&
      i.ips.length &&
      ((a = dnsx.dial(s, i.ips)), (e.resolvedIp = a));
  }
  a || (a = s);
  var l = "https:" === o.protocol,
    u = !(!e._maskSni || !isCacheFlyHost(s, a));
  u && (l = !0);
  var c,
    p = {};
  for (c in e.headers)
    Object.prototype.hasOwnProperty.call(e.headers, c) && (p[c] = e.headers[c]);
  for (c in r || {})
    Object.prototype.hasOwnProperty.call(r, c) && (p[c] = r[c]);
  var d = l ? 443 : 80,
    h = u && "80" === o.port ? 443 : o.port || d;
  (p.Host = o.host || s + (h !== d ? ":" + h : ""));
  var ag = upstream.agentFor(l, a, h);
  /* Mantener el pool moderado de la ruta directa de 2.2.45: evita crear un
     socket por cada segmento HLS sin almacenar segmentos ni alterar sus
     timestamps. Los reintentos de red siguen bajo control de forward(). */
  ag || (ag = e._socketRetry ? !1 : l ? httpsAgent : httpAgent);
  return {
    secure: l,
    options: {
      hostname: a,
      host: a,
      servername: u ? "cachefly.net" : s,
      rejectUnauthorized: !1,
      port: h,
      path: o.path,
      method: t,
      headers: p,
      agent: ag,
    },
  };
}
function sourceLength(e, t) {
  if (e.contentLength > 0) return t(null, e.contentLength);
  e.lengthWaiters
    ? e.lengthWaiters.push(t)
    : ((e.lengthWaiters = [t]),
      resolveHostIp(e, function (t) {
        var r = mediaRequest(e, "GET", { Range: "bytes=0-0" }, t),
          n = (r.secure ? https : http).request(r.options, function (t) {
            var r = /\/(\d+)$/.exec(String(t.headers["content-range"] || "")),
              n = r
                ? parseInt(r[1], 10)
                : parseInt(t.headers["content-length"], 10);
            t.resume();
            var o = e.lengthWaiters || [];
            ((e.lengthWaiters = null), n > 0 && (e.contentLength = n));
            for (var s = 0; s < o.length; s++)
              o[s](n > 0 ? null : new Error("el CDN no informó el tamaño"), n);
          });
        (n.setTimeout(15e3, function () {
          try {
            n.abort();
          } catch (e) {}
        }),
          n.on("error", function (t) {
            var r = e.lengthWaiters || [];
            e.lengthWaiters = null;
            for (var n = 0; n < r.length; n++) r[n](t);
          }),
          n.end());
      }));
}
function readRange(e, t, r, n) {
  resolveHostIp(e, function (o) {
    var s = mediaRequest(e, "GET", { Range: "bytes=" + t + "-" + r }, o),
      a = (s.secure ? https : http).request(s.options, function (e) {
        var t = [];
        (e.on("data", function (e) {
          t.push(e);
        }),
          e.on("end", function () {
            n(
              e.statusCode >= 200 && e.statusCode < 300
                ? null
                : new Error("rango rechazado"),
              Buffer.concat(t)
            );
          }));
      });
    (a.setTimeout(25e3, function () {
      try {
        a.abort();
      } catch (e) {}
    }),
      a.on("error", function (e) {
        n(e);
      }),
      a.end());
  });
}
function sendVirtualHls(e, t, r, n) {
  sourceLength(n, function (o, s) {
    if (o)
      return (
        t.writeHead(502, {
          "Content-Type": "text/plain",
          "Access-Control-Allow-Origin": "*",
        }),
        void t.end("no se pudo crear el manifiesto HLS")
      );
    n.indexer ||
      ((n.indexer = tsIndexer.create(s, function (e, t, r) {
        readRange(n, e, t, r);
      })),
      n.indexer.start());
    var a = n.indexer;
    if (a.segments.length || a.complete) {
      for (
        var i = [
            "#EXTM3U",
            "#EXT-X-VERSION:4",
            "#EXT-X-PLAYLIST-TYPE:VOD",
            "#EXT-X-TARGETDURATION:" + HLS_SEGMENT_SECONDS,
            "#EXT-X-MEDIA-SEQUENCE:0",
          ],
          l = 0;
        l < a.segments.length;
        l++
      ) {
        var u = a.segments[l];
        (i.push("#EXTINF:" + u.duration.toFixed(3) + ","),
          i.push("#EXT-X-BYTERANGE:" + (u.end - u.start + 1) + "@" + u.start),
          i.push("stream.ts"));
      }
      a.complete && i.push("#EXT-X-ENDLIST");
      var c = i.join("\n") + "\n";
      (t.writeHead(200, {
        "Content-Type": "application/vnd.apple.mpegurl",
        "Content-Length": Buffer.byteLength(c),
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
      }),
        t.end(c));
    } else
      a.when(function () {
        sendVirtualHls(e, t, r, n);
      });
  });
}
function base64Url(e) {
  return new Buffer(String(e), "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}
function fromBase64Url(e) {
  for (var t = String(e).replace(/-/g, "+").replace(/_/g, "/"); t.length % 4;)
    t += "=";
  return new Buffer(t, "base64").toString("utf8");
}
function hlsChildUrl(e, t, r) {
  return r && 0 !== r.indexOf("data:")
    ? baseUrl() + "/hls/" + e + "/" + base64Url(urlmod.resolve(t, r))
    : r;
}
function noteHls(lines, is247, outText) {
  var segs = 0,
    type = "LIVE",
    target = 0,
    ms = "",
    endlist = 0,
    startTag = "",
    outSegs,
    outMs,
    outLines,
    oi,
    i,
    s,
    m;
  for (i = 0; i < lines.length; i++) {
    s = lines[i] || "";
    if (s && "#" !== s.charAt(0)) segs++;
    else {
      if (0 === s.indexOf("#EXT-X-PLAYLIST-TYPE:"))
        type = s.slice(22).trim();
      if (0 === s.indexOf("#EXT-X-ENDLIST")) endlist = 1;
      m = /^#EXT-X-TARGETDURATION:\s*([\d.]+)/.exec(s);
      if (m) target = parseFloat(m[1]) || 0;
      if (0 === s.indexOf("#EXT-X-MEDIA-SEQUENCE:"))
        ms = s.slice(22).trim();
      if (0 === s.indexOf("#EXT-X-START:")) startTag = s.slice(13).trim();
    }
  }
  outSegs = segs;
  outMs = ms;
  if (outText) {
    outLines = String(outText || "").split(/\r?\n/);
    outSegs = 0;
    for (oi = 0; oi < outLines.length; oi++) {
      if (outLines[oi] && "#" !== outLines[oi].charAt(0)) outSegs++;
      if (0 === (outLines[oi] || "").indexOf("#EXT-X-MEDIA-SEQUENCE:"))
        outMs = outLines[oi].slice(22).trim();
    }
  }
  stats.hls.push({
    at: Date.now(),
    segs: segs,
    out: outSegs,
    type: String(type || "LIVE").slice(0, 8),
    end: endlist,
    tgt: target,
    ms: String(ms || "").slice(0, 14),
    oms: String(outMs || "").slice(0, 14),
    st: String(startTag || "").slice(0, 22),
    l247: is247 ? 1 : 0,
  });
  while (stats.hls.length > 6) stats.hls.shift();
}
function rewriteHlsManifest(e, t, r, is247, isFirst, state) {
  var n = String(e || "")
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/);
  for (var o = 0; o < n.length; o++) {
    var s = n[o];
    if (s) {
      if ("#" !== s.charAt(0)) {
        n[o] = hlsChildUrl(t, r, s);
      } else if (-1 !== s.indexOf("URI=")) {
        n[o] = s.replace(/URI=("|')([^"']+)\1/g, function (e, n, o) {
          return "URI=" + n + hlsChildUrl(t, r, o) + n;
        });
      }
    }
  }
  /* Detección común a todos los manifiestos: un manifiesto finito (VOD o con
     #EXT-X-ENDLIST) no se modifica nunca. */
  var finite = !1,
    target = 0,
    i2,
    s2,
    m2,
    segStarts = [],
    isMaster = !1;
  for (i2 = 0; i2 < n.length; i2++) {
    s2 = n[i2] || "";
    if (
      0 === s2.indexOf("#EXT-X-PLAYLIST-TYPE:VOD") ||
      0 === s2.indexOf("#EXT-X-ENDLIST")
    )
      finite = !0;
    /* Un manifiesto maestro lista variantes, no segmentos: nunca se renumera
       (insertar #EXT-X-MEDIA-SEQUENCE ahí sería inválido). */
    if (-1 !== s2.indexOf("-STREAM-INF") || 0 === s2.indexOf("#EXT-X-MEDIA:"))
      isMaster = !0;
    m2 = /^#EXT-X-TARGETDURATION:\s*([\d.]+)/.exec(s2);
    if (m2) target = parseFloat(m2[1]) || 0;
    if (0 === s2.indexOf("#EXTINF")) segStarts.push(i2);
  }
  /* Canales 24/7 en vivo: el reproductor nativo de webOS arranca en el primer
     segmento del manifiesto, no en el borde en vivo. Si la ventana del CDN es
     corta (p. ej. 6 segmentos de 5 s), ese primer segmento sale de la ventana
     a los pocos segundos y el vídeo se congela y salta hacia adelante.
     Solución: se entregan solo los últimos segmentos de la ventana, dejando
     margen detrás del borde en vivo, y se añade #EXT-X-START como refuerzo.
     Este recorte se aplica solo a los 24/7; los canales en vivo normales se
     entregan completos. */
  if (is247 && !finite) {
    if (segStarts.length >= 5) {
      var drop = Math.ceil(10 / (target || 5)),
        cutAt,
        head,
        keyTag = "",
        mapTag = "";
      if (drop < 1) drop = 1;
      if (drop > 3) drop = 3;
      if (drop > segStarts.length - 3) drop = segStarts.length - 3;
      if (drop > 0) {
        cutAt = segStarts[drop];
        head = n.slice(0, segStarts[0]);
        var discDropped = 0;
        for (i2 = segStarts[0]; i2 < cutAt; i2++) {
          s2 = n[i2] || "";
          if (0 === s2.indexOf("#EXT-X-KEY:")) keyTag = s2;
          if (0 === s2.indexOf("#EXT-X-MAP:")) mapTag = s2;
          if (0 === s2.indexOf("#EXT-X-DISCONTINUITY")) discDropped++;
        }
        /* La secuencia debe corresponder al primer segmento entregado. */
        for (i2 = 0; i2 < head.length; i2++) {
          s2 = head[i2] || "";
          if (0 === s2.indexOf("#EXT-X-MEDIA-SEQUENCE:"))
            head[i2] =
              "#EXT-X-MEDIA-SEQUENCE:" +
              ((parseInt(s2.slice(22), 10) || 0) + drop);
          if (0 === s2.indexOf("#EXT-X-DISCONTINUITY-SEQUENCE:"))
            head[i2] =
              "#EXT-X-DISCONTINUITY-SEQUENCE:" +
              ((parseInt(s2.slice(30), 10) || 0) + discDropped);
        }
        if (keyTag) head.push(keyTag);
        if (mapTag) head.push(mapTag);
        n = head.concat(n.slice(cutAt));
      }
    }
    if (!finite) {
      var startAt = -1,
        headerAt = 0;
      for (i2 = 0; i2 < n.length; i2++) {
        s2 = n[i2] || "";
        if (0 === s2.indexOf("#EXT-X-START:")) startAt = i2;
        if (
          0 === s2.indexOf("#EXT-X-VERSION:") ||
          0 === s2.indexOf("#EXT-X-TARGETDURATION:") ||
          0 === s2.indexOf("#EXT-X-MEDIA-SEQUENCE:") ||
          0 === s2.indexOf("#EXT-X-PLAYLIST-TYPE:")
        )
          headerAt = i2;
      }
      if (startAt >= 0) {
        n.splice(startAt, 1);
        if (startAt < headerAt) headerAt--;
      }
      n.splice(headerAt + 1, 0, "#EXT-X-START:TIME-OFFSET=-15");
    }
  }
  /* La CDN replica los canales en vivo en varios orígenes y cada uno devuelve
     un #EXT-X-MEDIA-SEQUENCE con un desfase distinto (salta -1, -43, +47…).
     El reproductor nativo interpreta esos saltos como un cambio de posición:
     la imagen se congela, se adelanta y retrocede. Se renumera de forma
     monotónica por segmento (clave = URI del segmento) para que la secuencia
     siempre avance y sea coherente. Se aplica a todos los canales en vivo
     (24/7 y normales) y nunca a VOD, ENDLIST ni reproducción no en vivo. */
  if (!finite && !isMaster && state && state.isLive) {
    var segKeys = [],
      k2,
      key,
      firstKey,
      newMs,
      msLineAt = -1,
      mk,
      occ = {};
    for (i2 = 0; i2 < n.length; i2++) {
      s2 = n[i2] || "";
      if (s2 && "#" !== s2.charAt(0)) {
        /* Un URI repetido en el mismo manifiesto (p. ej. segmentos por
           #EXT-X-BYTERANGE) se distingue por su orden de aparición, que es
           estable entre refrescos. */
        if (!Object.prototype.hasOwnProperty.call(occ, s2)) occ[s2] = 0;
        occ[s2]++;
        segKeys.push(occ[s2] > 1 ? s2 + "#" + occ[s2] : s2);
      }
      if (0 === s2.indexOf("#EXT-X-MEDIA-SEQUENCE:")) msLineAt = i2;
    }
    if (segKeys.length) {
      var seqState = state || {};
      if (!seqState.hlsSeqMap) {
        seqState.hlsSeqMap = {};
        seqState.hlsSeqNext = msLineAt >= 0
          ? parseInt(n[msLineAt].slice(22), 10) || 0
          : 0;
      }
      for (k2 = 0; k2 < segKeys.length; k2++) {
        key = segKeys[k2];
        if (!Object.prototype.hasOwnProperty.call(seqState.hlsSeqMap, key))
          seqState.hlsSeqMap[key] = seqState.hlsSeqNext++;
      }
      firstKey = segKeys[0];
      newMs = seqState.hlsSeqMap[firstKey];
      if (msLineAt >= 0) n[msLineAt] = "#EXT-X-MEDIA-SEQUENCE:" + newMs;
      else n.splice(1, 0, "#EXT-X-MEDIA-SEQUENCE:" + newMs);
      for (mk in seqState.hlsSeqMap)
        Object.prototype.hasOwnProperty.call(seqState.hlsSeqMap, mk) &&
          seqState.hlsSeqMap[mk] < newMs - 60 &&
          delete seqState.hlsSeqMap[mk];
    }
  }
  return n.join("\n");
}
function forward(e, t, r, n) {
  activeToken !== n && (killActiveStreams(), (activeToken = n));
  var o = {};
  (e.headers.range && (o.Range = e.headers.range),
    e.headers["if-range"] && (o["If-Range"] = e.headers["if-range"]),
    resolveHostIp(r, function (s) {
      if (!t.finished) {
        var a = mediaRequest(r, "HEAD" === e.method ? "HEAD" : "GET", o, s),
          i = a.secure,
          l = a.options;
        if (t.socket)
          try {
            t.socket.setNoDelay(!0);
          } catch (e) {}
        var u = { upstream: null, res: t, req: e, up: null };
        (activeUpstreams.push(u),
          e.on("close", p),
          e.on("aborted", p),
          t.on("close", p),
          t.on("finish", p),
          t.on("error", p));
        var retryUpstream = null,
          c = (i ? https : http).request(l, function (o) {
          if (((u.up = o), o.socket))
            try {
              o.socket.setNoDelay(!0);
            } catch (e) {}
          (stats.reqs++,
            (stats.lastStatus = o.statusCode || 0),
            (stats.lastAt = Date.now()),
            o.statusCode >= 400 && stats.badStatus++);
          if ((c.setTimeout(0), c.socket))
            try {
              c.socket.setTimeout(0);
            } catch (e) {}
          if (
            !r._maskSni &&
            isCacheFlyHost(urlmod.parse(r.url || "").hostname, s) &&
            (403 === o.statusCode || 451 === o.statusCode)
          )
            return (
              o.resume(),
              console.log(
                "[proxy] CDN CacheFly respondió " +
                  o.statusCode +
                  ", reintentando con SNI camuflado..."
              ),
              (r._maskSni = !0),
              (r.resolvedIp = ""),
              p(),
              forward(e, t, r, n)
            );
          if (
            !t.headersSent &&
            r &&
            !r.hlsState &&
            o.statusCode >= 400 &&
            416 !== o.statusCode &&
            r.backupUrls &&
            r.backupIndex < r.backupUrls.length
          ) {
            var bItem = r.backupUrls[r.backupIndex++],
              bUrl =
                bItem && "string" == typeof bItem ? bItem : bItem && bItem.url;
            if (bUrl)
              return (
                o.resume(),
                console.log(
                  "[proxy] upstream respondió HTTP " +
                    o.statusCode +
                    ", reintentando con CDN alternativa: " +
                    bUrl
                ),
                (r.url = bUrl),
                bItem && bItem.headers && (r.headers = bItem.headers),
                (r.resolvedIp = ""),
                (r._retriedProtocol = !1),
                (r._maskSni = !1),
                (r._dnsRetry = !1),
                (r._socketRetry = !1),
                p(),
                forward(e, t, r, n)
              );
          }
          var a = (o.headers["content-type"] || "").toLowerCase(),
            i = "video/mp2t";
          -1 !== a.indexOf("mp4")
            ? (i = "video/mp4")
            : (-1 !== a.indexOf("mpegurl") ||
                (r.url && -1 !== r.url.indexOf(".m3u8"))) &&
              (i = "application/vnd.apple.mpegurl");
          var l = o.statusCode < 400 && "application/vnd.apple.mpegurl" === i,
            d = {
              "Content-Type": i,
              "Accept-Ranges": o.headers["accept-ranges"] || "bytes",
              "Access-Control-Allow-Origin": "*",
              "Cache-Control": l
                ? "no-cache, no-store"
                : "private, max-age=120",
              Connection: "keep-alive",
            };
          if (
            (o.headers["content-length"] &&
              (d["Content-Length"] = o.headers["content-length"]),
            o.headers["content-range"] &&
              (d["Content-Range"] = o.headers["content-range"]),
            "HEAD" === e.method)
          )
            return (
              t.writeHead(o.statusCode || 200, d),
              t.end(),
              void o.resume()
            );
          if (l) {
            var h = [];
            return (
              o.on("data", function (e) {
                h.push(e);
              }),
              o.on("error", function () {
                p();
              }),
              void o.on("end", function () {
                var isFirst = !r.manifestCount;
                r.manifestCount = (r.manifestCount || 0) + 1;
                var rawManifest = Buffer.concat(h).toString("utf8");
                var e = rewriteHlsManifest(
                  rawManifest,
                  n,
                  r.url,
                  r.isLive && r.is247,
                  isFirst,
                  r.hlsState || r
                );
                noteHls(
                  String(rawManifest || "").replace(/^\uFEFF/, "").split(/\r?\n/),
                  r.isLive && r.is247,
                  e
                );
                (delete d["Content-Length"],
                  delete d["Content-Range"],
                  (d["Content-Length"] = Buffer.byteLength(e)));
                try {
                  (t.writeHead(o.statusCode || 200, d), t.end(e));
                } catch (e) {
                  p();
                }
              })
            );
          }
          (t.writeHead(o.statusCode || 200, d),
            o.on("error", function () {
              p();
            }),
            o.pipe(t));
        });
        if (((u.upstream = c), c.socket))
          try {
            c.socket.setNoDelay(!0);
          } catch (e) {}
        (c.setTimeout(15e3, function () {
          /* Antes, un CDN con la IP filtrada se quedaba 25 s colgado y luego
             devolvía 504 sin probar nada más. Ahora el tiempo agotado entra
             en la misma cadena de rescate que un error de conexión. */
          (stats.timeouts++, (stats.lastError = "tiempo agotado"));
          if (retryUpstream) return retryUpstream(new Error("tiempo agotado"));
          try {
            c.abort();
          } catch (e) {}
          p();
        }),
          (retryUpstream = function (o) {
            (stats.errors++,
              (stats.lastError = String((o && (o.code || o.message)) || "error")),
              (stats.lastAt = Date.now()));
            if (r && r.url) {
              var s = urlmod.parse(r.url).hostname,
                a = dnsx.cached(s);
              a &&
                a.ips &&
                a.ips.length > 1 &&
                (r.resolvedIp = dnsx.dial(s, a.ips));
            }
            if (
              !t.headersSent &&
              r &&
              !r._socketRetry &&
              o &&
              ("ECONNRESET" === o.code || "EPIPE" === o.code)
            )
              return (
                (r._socketRetry = !0),
                p(),
                forward(e, t, r, n)
              );
            if (
              !t.headersSent &&
              r &&
              !r._maskSni &&
              isCacheFlyHost(urlmod.parse(r.url || "").hostname, r.resolvedIp)
            )
              return (
                console.log(
                  "[proxy] upstream CacheFly falló (" +
                    (o && (o.code || o.message)) +
                    "), reintentando con SNI camuflado cachefly.net..."
                ),
                (r._maskSni = !0),
                (r.resolvedIp = ""),
                p(),
                forward(e, t, r, n)
              );
            if (
              !t.headersSent &&
              r &&
              !r._retriedProtocol &&
              /^https?:\/\//i.test(r.url || "")
            )
              return (
                (r._retriedProtocol = !0),
                (r._dnsRetry = !1),
                /^https:\/\//i.test(r.url)
                  ? (console.log(
                      "[proxy] upstream HTTPS falló (" +
                        (o && (o.code || o.message)) +
                        "), reintentando con HTTP compatible..."
                    ),
                    (r.url = r.url.replace(/^https:\/\//i, "http://")),
                    (r.resolvedIp = ""),
                    p(),
                    forward(e, t, r, n))
                  : (console.log(
                      "[proxy] upstream HTTP falló (" +
                        (o && (o.code || o.message)) +
                        "), reintentando con HTTPS por posible bloqueo DPI..."
                    ),
                    (r.url = r.url.replace(/^http:\/\//i, "https://")),
                    (r.resolvedIp = ""),
                    p(),
                    forward(e, t, r, n))
              );
            /* El DNS del operador puede devolver una IP envenenada que no
               conecta (bloqueo de anoche). Se descarta la caché y se vuelve a
               resolver, forzando DoH, una sola vez por petición. */
            if (
              !t.headersSent &&
              r &&
              !r._dnsRetry &&
              r.url &&
              /^https?:\/\//i.test(r.url)
            ) {
              var dh = urlmod.parse(r.url).hostname;
              if (dh && !dnsx.isIpv4(dh)) {
                return (
                  (r._dnsRetry = !0),
                  dnsx.clearCache(dh),
                  (r.resolvedIp = ""),
                  console.log(
                    "[proxy] upstream falló en " +
                      dh +
                      " (" +
                      (o && (o.code || o.message)) +
                      "), renovando DNS por DoH..."
                  ),
                  p(),
                  forward(e, t, r, n)
                );
              }
            }
            if (
              !t.headersSent &&
              r &&
              !r.hlsState &&
              r.backupUrls &&
              r.backupIndex < r.backupUrls.length
            ) {
              var i = r.backupUrls[r.backupIndex++],
                l = i && "string" == typeof i ? i : i && i.url;
              if (l)
                return (
                  console.log(
                    "[proxy] upstream falló (" +
                      (o && (o.code || o.message)) +
                      "), reintentando con CDN alternativa: " +
                      l
                  ),
                  (r.url = l),
                  i && i.headers && (r.headers = i.headers),
                  (r.resolvedIp = ""),
                  (r._retriedProtocol = !1),
                  (r._maskSni = !1),
                  (r._dnsRetry = !1),
                  (r._socketRetry = !1),
                  p(),
                  forward(e, t, r, n)
                );
            }
            if (t.headersSent)
              try {
                t.destroy();
              } catch (e) {}
            else
              try {
                (t.writeHead(502, {
                  "Content-Type": "text/plain",
                  "Access-Control-Allow-Origin": "*",
                }),
                  t.end("upstream error"));
              } catch (e) {}
            p();
          }),
          c.on("error", retryUpstream),
          c.end());
      }
      function p() {
        var eIdx;
        try {
          retryUpstream = null;
          e.removeListener("close", p);
          e.removeListener("aborted", p);
          t.removeListener("close", p);
          t.removeListener("finish", p);
          t.removeListener("error", p);
        } catch (errClean) {}
        if (c) {
          try {
            c.setTimeout(0);
            c.removeAllListeners("error");
            c.on("error", function () {});
          } catch (errReq) {}
        }
        if (
          (-1 !== (eIdx = activeUpstreams.indexOf(u)) &&
            activeUpstreams.splice(eIdx, 1),
          u.up)
        ) {
          try {
            u.up.unpipe();
          } catch (errUp1) {}
          try {
            "function" == typeof u.up.destroy && u.up.destroy();
          } catch (errUp2) {}
          try {
            u.up.socket && u.up.socket.destroy();
          } catch (errUp3) {}
          u.up = null;
        }
        try {
          u.upstream && u.upstream.abort();
        } catch (errUp4) {}
        try {
          u.upstream && u.upstream.socket && u.upstream.socket.destroy();
        } catch (errUp5) {}
        ((u.upstream = null), (u.res = null), (u.req = null));
      }
    }));
}
/* Instrumentación de diagnóstico (solo lectura): apunta cada segmento que pide
   el reproductor con su estado, tamaño y latencia. No modifica la respuesta. */
function noteSegBegin(path, res) {
  var bw = 0;
  try {
    bw = (res && res.socket && res.socket.bytesWritten) || 0;
  } catch (e) {}
  var rec = {
    at: Date.now(),
    p: String(path || "").slice(-26),
    code: 0,
    len: 0,
    ms: 0,
    err: "",
  };
  stats.seg.push(rec);
  while (stats.seg.length > 12) stats.seg.shift();
  return {
    rec: rec,
    t0: rec.at,
    bw0: bw,
    res: res,
  };
}
function noteSegEnd(h, res, failed) {
  if (!h || !h.rec) return;
  h.rec.ms = Date.now() - h.t0;
  h.rec.code = (res && res.statusCode) || h.rec.code || 0;
  try {
    var cl = res && res.getHeader ? res.getHeader("content-length") : 0;
    h.rec.len = parseInt(cl, 10) || 0;
  } catch (e) {}
  if (!h.rec.len)
    try {
      var bw = (res && res.socket && res.socket.bytesWritten) || 0;
      h.rec.len = bw > h.bw0 ? bw - h.bw0 : 0;
    } catch (e) {}
  h.rec.err = failed ? String(failed).slice(0, 24) : "";
}
function handler(e, t) {
  try {
    e.setTimeout(0);
  } catch (e) {}
  try {
    t.setTimeout(0);
  } catch (e) {}
  if ("OPTIONS" === e.method)
    return (
      t.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "Range",
      }),
      void t.end()
    );
  if ("/media/abort" === e.url)
    return (
      killActiveStreams(),
      (activeToken = null),
      t.writeHead(200, {
        "Content-Type": "text/plain",
        "Access-Control-Allow-Origin": "*",
      }),
      void t.end("aborted")
    );
  var r = /^\/sub\/([a-f0-9]{24})\.srt$/.exec(e.url || "");
  if (r) {
    var n = subtitleTokens[r[1]];
    return n
      ? void sendSubtitle(e, t, n)
      : (t.writeHead(410, {
          "Content-Type": "text/plain",
          "Access-Control-Allow-Origin": "*",
        }),
        void t.end("expired"));
  }
  var o = /^\/hls\/([a-f0-9]{24})\/([A-Za-z0-9_-]+)$/.exec(
    (e.url || "").split("?")[0]
  );
  if (o) {
    var s = tokens[o[1]];
    if (!s)
      return (
        t.writeHead(410, {
          "Content-Type": "text/plain",
          "Access-Control-Allow-Origin": "*",
        }),
        void t.end("expired")
      );
    var a = fromBase64Url(o[2]);
    if (!/^https?:\/\//i.test(a))
      return (
        t.writeHead(400, {
          "Content-Type": "text/plain",
          "Access-Control-Allow-Origin": "*",
        }),
        void t.end("invalid hls child")
      );
    var childHost = urlmod.parse(a).hostname,
      pinnedIp = "";
    s.childIps || (s.childIps = {});
    if (s.childIps[childHost]) {
      pinnedIp = s.childIps[childHost];
    } else {
      var cd = dnsx.cached(childHost);
      if (cd && cd.ips && cd.ips.length) {
        pinnedIp = cd.ips[0];
        s.childIps[childHost] = pinnedIp;
      }
    }
    var segH = noteSegBegin(a, t);
    t.on("finish", function () {
      noteSegEnd(segH, t, "");
    });
    t.on("close", function () {
      if (!t.writableFinished) noteSegEnd(segH, t, "cortado");
    });
    return void forward(
      e,
      t,
      {
        url: a,
        headers: s.headers,
        duration: 0,
        resolvedIp: pinnedIp,
        backupUrls: s.backupUrls,
        backupIndex: s.backupIndex,
        isLive: s.isLive,
        is247: s.is247,
        hlsState: s,
      },
      o[1]
    );
  }
  var i = /^\/media\/([a-f0-9]{24})(?:\/([^\?#]*))?(?:[?#].*)?$/.exec(
    e.url || ""
  );
  if (!i)
    return (
      t.writeHead(404, {
        "Content-Type": "text/plain",
        "Access-Control-Allow-Origin": "*",
      }),
      void t.end("not found")
    );
  var l = i[1],
    u = i[2] || "",
    c = tokens[l];
  if (!c)
    return (
      t.writeHead(410, {
        "Content-Type": "text/plain",
        "Access-Control-Allow-Origin": "*",
      }),
      void t.end("expired")
    );
  -1 !== c.url.indexOf(".m3u8") || -1 === u.indexOf(".m3u8")
    ? forward(e, t, c, l)
    : sendVirtualHls(e, t, l, c);
}
function start(e) {
  if (server && port) return e(null, port);
  (((server = http.createServer(handler)).timeout = 0),
    "function" == typeof server.setTimeout && server.setTimeout(0),
    server.on("error", function (t) {
      e(t);
    }),
    server.listen(0, "127.0.0.1", function () {
      ((port = server.address().port), e(null, port));
    }));
}
function baseUrl() {
  return port ? "http://127.0.0.1:" + port : "";
}
module.exports = {
  start: start,
  add: add,
  addSubtitle: addSubtitle,
  baseUrl: baseUrl,
  port: function () {
    return port;
  },
  killActiveStreams: killActiveStreams,
  stats: function () {
    return {
      reqs: stats.reqs,
      errors: stats.errors,
      timeouts: stats.timeouts,
      badStatus: stats.badStatus,
      lastError: stats.lastError,
      lastStatus: stats.lastStatus,
      lastAt: stats.lastAt,
      hls: stats.hls.slice(),
      seg: stats.seg.slice(),
    };
  },
};
