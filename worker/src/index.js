import { searchKuwo, resolveKuwo } from "./kuwo.js";
const SEARCH = "https://mobilecdn.kugou.com/api/v3/search/song";
const CDN = "https://trackercdn.kugou.com/i/v2/";
const UA = "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36";
const CDN_SUFFIXES = [".kugou.com", ".kugou.net", ".kugou.cn", ".kgimg.com"];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/health") return json({ ok: true, service: "LenoMusic Worker", sources: ["kugou", "kuwo"] });
    if (url.pathname === "/api/sources") return json({ sources: [
      { id: "kugou", name: "酷狗", status: "ready", capabilities: ["search", "download"] },
      { id: "kuwo", name: "酷我", status: "ready", capabilities: ["search", "download"] },
      { id: "netease", name: "网易云音乐", status: "requires-official-access", capabilities: [], message: "需要网易云音乐官方开放平台应用授权后接入" },
      { id: "qq", name: "QQ音乐", status: "requires-official-access", capabilities: [], message: "当前没有可用的官方个人开发者音源下载接口" }
    ] });
    if (url.pathname === "/api/search" && request.method === "GET") return search(url);
    if (url.pathname === "/api/download" && request.method === "GET") return download(request, url);
    if (url.pathname.startsWith("/api/")) return json({ error: "Not found" }, 404);
    return env.ASSETS.fetch(request);
  }
};

async function search(url) {
  const keyword = (url.searchParams.get("q") || "").trim().slice(0, 100);
  const source = (url.searchParams.get("source") || "kugou").toLowerCase();
  const limit = Math.min(30, Math.max(1, Number(url.searchParams.get("limit")) || 20));
  if (!keyword) return json({ error: "请输入歌曲名或歌手名" }, 400);
  if (source === "kuwo") {
    try {
      const songs = await searchKuwo(keyword, limit);
      return json({ source: "酷我", count: songs.length, songs });
    } catch (error) { return json({ error: error.message || "酷我搜索失败" }, 502); }
  }
  if (source !== "kugou") return json({ error: source === "netease" ? "网易云音乐需要官方开放平台应用授权，当前 Worker 尚未配置授权" : "该音源尚未接入可授权的完整下载接口" }, 501);
  const endpoint = SEARCH + "?" + new URLSearchParams({
    format: "json", keyword, page: "1", pagesize: String(limit), showtype: "1"
  });
  try {
    const response = await fetch(endpoint, {
      headers: { "User-Agent": UA, "Accept": "application/json", "Referer": "https://www.kugou.com/" }
    });
    if (!response.ok) return json({ error: "酷狗搜索暂时不可用", upstreamStatus: response.status }, 502);
    const payload = await response.json();
    if (!Array.isArray(payload && payload.data && payload.data.info)) return json({ error: "音源返回了无法识别的数据" }, 502);
    const songs = payload.data.info.map((song) => {
      const tiers = [];
      if (isFree(song, "sqhash", "sqfilesize", "pay_type_sq", "price_sq", "sqprivilege"))
        tiers.push({ id: song.sqhash, label: "无损 FLAC", ext: "flac", size: Number(song.sqfilesize) });
      if (isFree(song, "320hash", "320filesize", "pay_type_320", "price_320", "320privilege"))
        tiers.push({ id: song["320hash"], label: "320K MP3", ext: "mp3", size: Number(song["320filesize"]) });
      if (isFree(song, "hash", "filesize", "pay_type", "price", "privilege"))
        tiers.push({ id: song.hash, label: "标准 MP3", ext: "mp3", size: Number(song.filesize) });
      if (!tiers.length) return null;
      return {
        name: cleanText(song.songname), artist: cleanText(song.singername),
        album: cleanText(song.album_name), duration: Number(song.duration) || 0, tiers
      };
    }).filter(Boolean);
    return json({ source: "酷狗", count: songs.length, songs });
  } catch (error) {
    return json({ error: "搜索失败，请稍后重试", detail: String(error && error.message || error) }, 502);
  }
}

function isFree(song, hashKey, sizeKey, payKey, priceKey, privilegeKey) {
  return Boolean(song && song[hashKey]) && Number(song[sizeKey]) > 0 &&
    Number(song[payKey] || 0) === 0 && Number(song[priceKey] || 0) === 0 &&
    Number(song[privilegeKey] || 0) === 0;
}

async function download(request, url) {
  const source = (url.searchParams.get("source") || "kugou").toLowerCase();
  if (source === "kuwo") return downloadKuwo(request, url);\n  if (source !== "kugou") return json({ error: "该音源尚未接入可授权的下载接口" }, 501);
  const hash = (url.searchParams.get("hash") || "").trim();
  if (!/^[a-fA-F0-9]{32}$/.test(hash)) return json({ error: "无效的歌曲标识" }, 400);
  try {
    const api = CDN + "?" + new URLSearchParams({
      cdnBackup: "1", behavior: "download", pid: "1", cmd: "21", appid: "1001",
      hash, key: md5(hash + "kgcloudv2")
    });
    const resolved = await fetch(api, { headers: { "User-Agent": UA, "Accept": "application/json" } });
    if (!resolved.ok) return json({ error: "音源解析失败" }, 502);
    const data = await resolved.json();
    if (Number(data && data.status) !== 1 || !Array.isArray(data.mp3Url))
      return json({ error: "该歌曲当前没有可用的免费下载地址" }, 403);
    const audioUrl = data.mp3Url.find((item) => typeof item === "string" && item.trim());
    if (!audioUrl) return json({ error: "音源没有返回下载地址" }, 502);
    const upstream = await fetchAllowedAudio(audioUrl, request.headers.get("Range"));
    if (!upstream.ok && upstream.status !== 206) return json({ error: "远程音频下载失败", upstreamStatus: upstream.status }, 502);
    const ext = inferExtension(upstream.headers.get("content-type"), audioUrl);
    const name = safeFilename(url.searchParams.get("name") || "LenoMusic");
    const artist = safeFilename(url.searchParams.get("artist") || "");
    const filename = name + (artist ? " - " + artist : "") + "." + ext;
    const headers = new Headers();
    ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified"].forEach((key) => {
      const value = upstream.headers.get(key);
      if (value) headers.set(key, value);
    });
    headers.set("Content-Type", upstream.headers.get("content-type") || mimeFor(ext));
    headers.set("Content-Disposition", "attachment; filename=\"" + asciiFilename(filename) + "\"; filename*=UTF-8''" + encodeURIComponent(filename));
    headers.set("Cache-Control", "no-store");
    headers.set("X-Content-Type-Options", "nosniff");
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch (error) {
    return json({ error: "下载失败，请稍后重试", detail: String(error && error.message || error) }, 502);
  }
}


async function downloadKuwo(request, url) {
  const id = (url.searchParams.get("id") || "").trim();
  const format = (url.searchParams.get("format") || "mp3").trim();
  if (!/^\\d+$/.test(id) || !["flac", "mp3", "mp3128"].includes(format))
    return json({ error: "无效的酷我歌曲参数" }, 400);
  try {
    const audioUrl = await resolveKuwo(id, format);
    const upstream = await fetchAllowedAudio(audioUrl, request.headers.get("Range"), "kuwo");
    if (!upstream.ok && upstream.status !== 206) return json({ error: "酷我远程音频下载失败", upstreamStatus: upstream.status }, 502);
    const ext = inferExtension(upstream.headers.get("content-type"), audioUrl);
    const filename = safeFilename(url.searchParams.get("name") || "LenoMusic") +
      (url.searchParams.get("artist") ? " - " + safeFilename(url.searchParams.get("artist")) : "") + "." + ext;
    const headers = new Headers();
    ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified"].forEach((key) => {
      const value = upstream.headers.get(key); if (value) headers.set(key, value);
    });
    headers.set("Content-Type", upstream.headers.get("content-type") || mimeFor(ext));
    headers.set("Content-Disposition", "attachment; filename=\"" + asciiFilename(filename) + "\"; filename*=UTF-8''" + encodeURIComponent(filename));
    headers.set("Cache-Control", "no-store"); headers.set("X-Content-Type-Options", "nosniff");
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch (error) { return json({ error: error.message || "酷我下载失败" }, 502); }
}

async function fetchAllowedAudio(rawUrl, range, source = "kugou") {
  let current = new URL(rawUrl);
  for (let attempt = 0; attempt < 4; attempt++) {
    if (!["https:", "http:"].includes(current.protocol) || !(source === "kuwo" ? isKuwoHost(current.hostname) : isAllowedHost(current.hostname)) || current.username || current.password)
      throw new Error("音源地址不在允许的 CDN 范围内");
    const headers = new Headers({ "User-Agent": UA, "Referer": "https://www.kugou.com/" });
    if (range) headers.set("Range", range);
    const response = await fetch(current, { headers, redirect: "manual" });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get("Location");
    if (!location) return response;
    current = new URL(location, current);
  }
  throw new Error("音源重定向次数过多");
}

function isKuwoHost(host) { const h = host.toLowerCase(); return [".kuwo.cn", ".kuwo.com", ".kwcdn.kuwo.cn"].some((suffix) => h === suffix.slice(1) || h.endsWith(suffix)); }\nfunction isAllowedHost(host) {
  const h = host.toLowerCase();
  return CDN_SUFFIXES.some((suffix) => h === suffix.slice(1) || h.endsWith(suffix));
}
function cleanText(value) {
  return String(value == null ? "" : value).replace(/<[^>]*>/g, "").replace(/[\u0000-\u001f]/g, "").trim();
}
function safeFilename(value) {
  return cleanText(value).replace(/[\\/:*?"<>|]/g, "_").replace(/\s+/g, " ").slice(0, 80) || "LenoMusic";
}
function asciiFilename(value) { return value.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_"); }
function inferExtension(contentType, audioUrl) {
  const type = (contentType || "").toLowerCase();
  if (type.includes("flac")) return "flac";
  if (type.includes("mpeg") || type.includes("mp3")) return "mp3";
  if (type.includes("mp4") || type.includes("m4a")) return "m4a";
  if (type.includes("ogg")) return "ogg";
  const match = new URL(audioUrl).pathname.toLowerCase().match(/\.(flac|mp3|m4a|ogg|wav|ape)$/);
  return match ? match[1] : "mp3";
}
function mimeFor(ext) {
  return ({ flac: "audio/flac", mp3: "audio/mpeg", m4a: "audio/mp4", ogg: "audio/ogg", wav: "audio/wav", ape: "audio/ape" })[ext] || "application/octet-stream";
}
function json(data, status) {
  return new Response(JSON.stringify(data), { status: status || 200, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
}

// Local MD5 implementation for the public Kugou CDN URL format; no runtime dependency.
function md5(input) {
  const bytes = new TextEncoder().encode(input), words = [];
  for (let i = 0; i < bytes.length; i++) words[i >> 2] = (words[i >> 2] || 0) | (bytes[i] << ((i % 4) * 8));
  const bits = bytes.length * 8;
  words[bits >> 5] = (words[bits >> 5] || 0) | (0x80 << (bits % 32));
  words[(((bits + 64) >>> 9) << 4) + 14] = bits;
  let a = 0x67452301, b = 0xefcdab89, c = 0x98badcfe, d = 0x10325476;
  const add = (x,y) => (x+y)|0, rol = (x,n) => (x<<n)|(x>>>(32-n));
  const cmn = (q,a0,b0,x,s,t) => add(rol(add(add(a0,q),add(x,t)),s),b0);
  const ff = (a0,b0,c0,d0,x,s,t) => cmn((b0&c0)|(~b0&d0),a0,b0,x,s,t);
  const gg = (a0,b0,c0,d0,x,s,t) => cmn((b0&d0)|(c0&~d0),a0,b0,x,s,t);
  const hh = (a0,b0,c0,d0,x,s,t) => cmn(b0^c0^d0,a0,b0,x,s,t);
  const ii = (a0,b0,c0,d0,x,s,t) => cmn(c0^(b0|~d0),a0,b0,x,s,t);
  const shifts = [[7,12,17,22],[5,9,14,20],[4,11,16,23],[6,10,15,21]], constants = [];
  for (let j=0;j<64;j++) constants[j] = Math.floor(Math.abs(Math.sin(j+1))*4294967296)|0;
  for (let i=0;i<words.length;i+=16) {
    let A=a,B=b,C=c,D=d,x=words.slice(i,i+16); while(x.length<16)x.push(0);
    for(let j=0;j<64;j++){
      let f,g,s;
      if(j<16){f=ff;g=j;s=shifts[0][j%4];}
      else if(j<32){f=gg;g=(5*j+1)%16;s=shifts[1][j%4];}
      else if(j<48){f=hh;g=(3*j+5)%16;s=shifts[2][j%4];}
      else{f=ii;g=(7*j)%16;s=shifts[3][j%4];}
      const next=f(A,B,C,D,x[g],s,constants[j]); A=D;D=C;C=B;B=next;
    }
    a=add(a,A);b=add(b,B);c=add(c,C);d=add(d,D);
  }
  return [a,b,c,d].map((n)=>[0,8,16,24].map((s)=>((n>>>s)&255).toString(16).padStart(2,"0")).join("")).join("");
}
