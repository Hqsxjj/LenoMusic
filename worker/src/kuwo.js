// Kuwo adapter: official search and official signed URL resolution.
// The upstream response itself decides availability; preview-only responses are rejected.
const SEARCH = "http://www.kuwo.cn/search/searchMusicBykeyWord";
const SIGNED = "http://nmobi.kuwo.cn/mobi.s?f=web&type=convert_url_with_sign";
const UA = "okhttp/3.10.0";
const SOURCES = [
  "kwplayerhd_ar_4.3.0.8_tianbao_T1A_qirui.apk",
  "kwplayercar_ar_6.0.0.9_B_jiakong_vh.apk",
  "kwplayercar_ar_6.0.1.0_apk_keluze.apk",
  "kwplayer_ar_4.4.2.7_B_nuoweida_vh.apk"
];

export async function searchKuwo(keyword, limit = 20) {
  const params = new URLSearchParams({
    vipver: "1", client: "kt", ft: "music", cluster: "0", strategy: "2012",
    encoding: "utf8", rformat: "json", mobi: "1", issubtitle: "1",
    show_copyright_off: "1", pn: "0", rn: String(limit), all: keyword
  });
  const response = await fetch(SEARCH + "?" + params, {
    headers: { "User-Agent": "Mozilla/5.0", "Accept": "application/json" }
  });
  if (!response.ok) throw new Error("酷我搜索暂时不可用");
  const data = await response.json();
  const items = Array.isArray(data.abslist) ? data.abslist : [];
  return items.map((s) => {
    const id = String(s.MUSICRID || "").replace(/^MUSIC_/, "");
    if (!id) return null;
    const tiers = parseMinfo(String(s.MINFO || ""));
    return {
      id, name: clean(s.SONGNAME), artist: clean(s.ARTIST), album: clean(s.ALBUM),
      duration: Number(s.DURATION) || 0, tiers
    };
  }).filter(Boolean);
}

function parseMinfo(minfo) {
  const tiers = [];
  for (const part of minfo.split(";")) {
    const fields = Object.fromEntries(part.split(",").map((x) => {
      const p = x.indexOf(":"); return p < 0 ? ["", ""] : [x.slice(0, p).trim(), x.slice(p + 1).trim()];
    }));
    const size = parseSize(fields.size || "");
    const ext = String(fields.format || "").toLowerCase();
    if (size > 0 && ["flac", "mp3", "m4a", "ogg", "ape", "wav"].includes(ext)) {
      const bitrate = Number(fields.bitrate) || 0;\n      const format = ext === "mp3" && bitrate > 0 && bitrate <= 128 ? "mp3128" : ext;\n      tiers.push({ id: fields.level || ext, label: ext === "mp3" && bitrate ? bitrate + "K MP3" : ext.toUpperCase(), ext, size, format });
    }
  }
  tiers.sort((a,b) => b.size - a.size);
  return tiers;
}
function parseSize(value) {
  const m = String(value).trim().match(/^(\d+(?:\.\d+)?)(Kb|Mb|Gb|b)$/i);
  if (!m) return 0;
  const unit = m[2].toLowerCase();
  return Math.round(Number(m[1]) * ({ b: 1, kb: 1024, mb: 1048576, gb: 1073741824 }[unit]));
}

export async function resolveKuwo(id, format) {
  if (!/^\d+$/.test(String(id))) throw new Error("无效的酷我歌曲标识");
  const br = format === "flac" ? "2000kflac" : format === "mp3128" ? "128kmp3" : "320kmp3";
  for (const source of SOURCES) {
    const url = SIGNED + "&br=" + encodeURIComponent(br) + "&rid=" + encodeURIComponent(id) +
      "&source=" + encodeURIComponent(source) + "&user=0";
    const r = await fetch(url, { headers: { "User-Agent": UA, "Accept": "application/json" } });
    if (!r.ok) continue;
    let j; try { j = await r.json(); } catch { continue; }
    const d = j && j.data;
    // Reject 6-second trial/preview payloads; only accept a full track response.
    if (Number(j.code) === 200 && d && Number(d.bitrate) > 1 && typeof d.url === "string" && d.url.startsWith("http")) return d.url;
  }
  throw new Error("酷我官方接口未返回完整歌曲音源（可能是试听、版权或权限限制）");
}
function clean(v) { return String(v == null ? "" : v).replace(/<[^>]*>/g, "").replace(/[\u0000-\u001f]/g, "").trim(); }
