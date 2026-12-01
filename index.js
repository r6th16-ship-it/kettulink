(function () {
  var metro = vendetta.metro;
  var FluxDispatcher = metro.common.FluxDispatcher;
  var UserStore = metro.findByStoreName("UserStore");
  var registerCommand = vendetta.commands.registerCommand;
  var showToast = vendetta.ui.toasts.showToast;

  var EPOCH = 1420070400000;
  var seq = 0;
  var fakes = []; // { id, channelId }
  var unregister = [];

  function snowflake(ms) {
    try {
      var n = ((BigInt(ms) - BigInt(EPOCH)) << BigInt(22)) | BigInt(seq++ % 4096);
      return n.toString();
    } catch (e) {
      return String(ms) + String(seq++);
    }
  }

  function toast(text) {
    try { showToast(text); } catch (e) {}
  }

  function authorOf(user) {
    return {
      id: user.id,
      username: user.username,
      discriminator: user.discriminator || "0",
      avatar: user.avatar,
      global_name: user.globalName || null,
      bot: !!user.bot,
      public_flags: user.publicFlags || 0,
    };
  }

  function arg(args, name) {
    for (var i = 0; i < args.length; i++) if (args[i].name === name) return args[i].value;
    return undefined;
  }

  function parseDuration(str) {
    if (!str) return 0;
    var p = String(str).split(":").map(Number);
    if (p.some(isNaN)) return 0;
    return p.length === 1 ? p[0] : p[0] * 60 + p[1];
  }

  function decodeHtml(s) {
    return String(s || "")
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
      .replace(/&#39;|&#x27;|&apos;/g, "'").replace(/&amp;/g, "&");
  }

  function metaContent(html, key) {
    var a = new RegExp("<meta[^>]+(?:property|name)=([\"'])" + key + "\\1[^>]*content=([\"'])(.*?)\\2", "i");
    var b = new RegExp("<meta[^>]+content=([\"'])(.*?)\\1[^>]*(?:property|name)=([\"'])" + key + "\\3", "i");
    var m = html.match(a);
    if (m) return decodeHtml(m[3]);
    m = html.match(b);
    return m ? decodeHtml(m[2]) : undefined;
  }

  function absUrl(u, base) {
    if (!u) return undefined;
    if (/^https?:\/\//i.test(u)) return u;
    if (u.indexOf("//") === 0) return "https:" + u;
    var origin = (base.match(/^https?:\/\/[^\/]+/i) || [""])[0];
    if (u.charAt(0) === "/") return origin + u;
    return undefined;
  }

  function fetchMeta(url) {
    var timeout = new Promise(function (_, reject) {
      setTimeout(function () { reject(new Error("timeout")); }, 6000);
    });
    var req = fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)" },
    }).then(function (r) { return r.text(); });
    return Promise.race([req, timeout]).then(function (html) {
      html = html.slice(0, 200000);
      var title = metaContent(html, "og:title") || metaContent(html, "twitter:title");
      if (!title) {
        var t = html.match(/<title[^>]*>([^<]*)<\/title>/i);
        if (t) title = decodeHtml(t[1]).trim();
      }
      return {
        title: title,
        description: metaContent(html, "og:description") || metaContent(html, "description"),
        image: absUrl(metaContent(html, "og:image") || metaContent(html, "twitter:image"), url),
        site: metaContent(html, "og:site_name"),
        color: metaContent(html, "theme-color"),
        card: metaContent(html, "twitter:card"),
        imgW: parseInt(metaContent(html, "og:image:width"), 10) || undefined,
        imgH: parseInt(metaContent(html, "og:image:height"), 10) || undefined,
      };
    });
  }

  function parseColor(c) {
    if (c == null || c === "") return undefined;
    var n = parseInt(String(c).replace("#", ""), 16);
    return isNaN(n) ? undefined : n;
  }

  function buildEmbed(url, o) {
    var host = (url.match(/^https?:\/\/(?:www\.)?([^\/?#]+)/i) || [])[1] || url;
    var e = { type: "link", url: url, title: o.title || host };
    if (o.description) e.description = o.description;
    if (o.site) e.provider = { name: o.site };
    var color = parseColor(o.color);
    if (color !== undefined) e.color = color;
    if (o.image) {
      var large = o.card === "summary_large_image";
      var img = {
        url: o.image,
        proxy_url: o.image,
        width: o.imgW || (large ? 1200 : 256),
        height: o.imgH || (large ? 630 : 256),
      };
      if (large) e.image = img; else e.thumbnail = img;
    }
    return e;
  }

  function insert(channelId, msg) {
    FluxDispatcher.dispatch({
      type: "MESSAGE_CREATE",
      channelId: channelId,
      message: msg,
      optimistic: false,
      isPushNotification: false,
    });
    fakes.push({ id: msg.id, channelId: channelId });
  }

  function baseMessage(channelId, authorUser, ts) {
    return {
      id: snowflake(ts),
      type: 0,
      content: "",
      channel_id: channelId,
      author: authorOf(authorUser),
      attachments: [],
      embeds: [],
      mentions: [],
      mention_roles: [],
      mention_everyone: false,
      pinned: false,
      tts: false,
      timestamp: new Date(ts).toISOString(),
      edited_timestamp: null,
      flags: 0,
      components: [],
    };
  }

  function opt(name, description, type, required) {
    return {
      name: name, displayName: name,
      description: description, displayDescription: description,
      type: type, required: !!required,
    };
  }

  function command(def) {
    var cmd = Object.assign({
      displayName: def.name,
      displayDescription: def.description,
      applicationId: "-1",
      inputType: 1,
      type: 1,
    }, def);
    unregister.push(registerCommand(cmd));
  }

  // type 3 = STRING, 4 = INTEGER, 5 = BOOLEAN, 6 = USER
  command({
    name: "kfakemessage",
    description: "Insert a fake message from a user (only you can see it)",
    options: [
      opt("user", "Who should appear to have sent it", 6, true),
      opt("content", "Message text", 3, true),
      opt("minutes-ago", "Show an older timestamp (does not reorder the chat)", 4, false),
      opt("embed", "Build a link preview for the first link (default: on)", 5, false),
      opt("embed-title", "Override the preview title", 3, false),
      opt("embed-description", "Override the preview description", 3, false),
      opt("embed-image", "Override the preview image URL", 3, false),
      opt("embed-site", "Override the site name shown above the title", 3, false),
      opt("embed-color", "Preview side-bar color as hex, e.g. #5865f2", 3, false),
    ],
    execute: function (args, ctx) {
      var channelId = ctx.channel.id;
      var user = UserStore.getUser(arg(args, "user"));
      if (!user) return toast("FakeMessage: user not found in cache");
      var ago = Number(arg(args, "minutes-ago")) || 0;
      var content = String(arg(args, "content"));
      var msg = baseMessage(channelId, user, Date.now() - ago * 60000);
      msg.content = content;
      var re = /<@!?(\d+)>/g, m, seen = {};
      while ((m = re.exec(content))) {
        var u = UserStore.getUser(m[1]);
        if (u && !seen[u.id]) { seen[u.id] = 1; msg.mentions.push(authorOf(u)); }
      }

      var link = content.match(/https?:\/\/[^\s<>]+/);
      if (!link || arg(args, "embed") === false) return insert(channelId, msg);

      var url = link[0];
      var over = {
        title: arg(args, "embed-title"),
        description: arg(args, "embed-description"),
        image: arg(args, "embed-image"),
        site: arg(args, "embed-site"),
        color: arg(args, "embed-color"),
      };
      toast("FakeMessage: building link preview...");
      return fetchMeta(url)
        .catch(function () { return {}; })
        .then(function (meta) {
          var merged = {};
          ["title", "description", "image", "site", "color"].forEach(function (k) {
            merged[k] = over[k] || meta[k];
          });
          merged.card = meta.card;
          merged.imgW = over.image ? undefined : meta.imgW;
          merged.imgH = over.image ? undefined : meta.imgH;
          var embed = buildEmbed(url, merged);
          embed.id = snowflake(Date.now());
          insert(channelId, msg);
          // real Discord delivers link previews via MESSAGE_UPDATE after the message
          setTimeout(function () {
            FluxDispatcher.dispatch({
              type: "MESSAGE_UPDATE",
              message: Object.assign({}, msg, { embeds: [embed] }),
            });
            toast("FakeMessage: preview added (" + embed.title + ")");
          }, 300);
        });
    },
  });

  command({
    name: "kfakecall",
    description: "Insert a fake call log entry in a DM (only you can see it)",
    options: [
      opt("user", "The other person", 6, true),
      opt("duration", "Call length as m:ss, e.g. 5:12", 3, false),
      opt("missed", "Show as a missed call", 5, false),
    ],
    execute: function (args, ctx) {
      var user = UserStore.getUser(arg(args, "user"));
      var me = UserStore.getCurrentUser();
      if (!user) return toast("FakeMessage: user not found in cache");
      var secs = parseDuration(arg(args, "duration"));
      var missed = !!arg(args, "missed");
      var start = Date.now() - secs * 1000;
      var msg = baseMessage(ctx.channel.id, user, start);
      msg.type = 3;
      msg.call = {
        participants: missed ? [user.id] : [user.id, me.id],
        ended_timestamp: new Date(start + secs * 1000).toISOString(),
      };
      insert(ctx.channel.id, msg);
    },
  });

  command({
    name: "kfakeclear",
    description: "Remove every fake message and call inserted this session",
    options: [],
    execute: function () {
      var n = fakes.length;
      clearAll();
      toast("FakeMessage: removed " + n);
    },
  });

  function clearAll() {
    fakes.forEach(function (f) {
      FluxDispatcher.dispatch({ type: "MESSAGE_DELETE", id: f.id, channelId: f.channelId });
    });
    fakes = [];
  }

  return {
    onUnload: function () {
      clearAll();
      unregister.forEach(function (u) { try { u(); } catch (e) {} });
      unregister = [];
    },
  };
})()
