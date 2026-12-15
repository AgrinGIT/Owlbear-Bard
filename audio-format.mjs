// Structural checks before writing untrusted data. Decoding still depends on the browser.
const tag = (data, i) => String.fromCharCode(...data.subarray(i, i + 4));

function wav(data, view) {
  if (tag(data, 0) !== "RIFF" || tag(data, 8) !== "WAVE" || view.getUint32(4, true) + 8 !== data.length) return false;
  let format = false, samples = false;
  for (let i = 12; i + 8 <= data.length;) {
    const n = view.getUint32(i + 4, true);
    if (i + 8 + n > data.length) return false;
    if (tag(data, i) === "fmt " && n >= 16) {
      format = [1, 3, 65534].includes(view.getUint16(i + 8, true))
        && view.getUint16(i + 10, true) > 0 && view.getUint32(i + 12, true) > 0
        && view.getUint16(i + 20, true) > 0 && view.getUint16(i + 22, true) > 0;
    }
    if (tag(data, i) === "data" && n > 0) samples = true;
    i += 8 + n + (n % 2);
  }
  return format && samples;
}

function mp3(data) {
  let i = 0;
  if (tag(data, 0).startsWith("ID3")) {
    i = 10 + data.subarray(6, 10).reduce((size, byte) => size * 128 + (byte & 127), 0);
  }
  // Require two complete, adjacent Layer III frames (VBR is allowed).
  for (let frame = 0; frame < 2; frame++) {
    if (data[i] !== 255 || (data[i + 1] & 230) !== 226) return false;
    const version = (data[i + 1] >> 3) & 3;
    const kbps = (version === 3 ? [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320]
      : [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160])[data[i + 2] >> 4];
    const hz = [44100,48000,32000][(data[i + 2] >> 2) & 3] / [4,0,2,1][version];
    if (version === 1 || !kbps || !hz) return false;
    i += Math.floor((version === 3 ? 144000 : 72000) * kbps / hz) + ((data[i + 2] >> 1) & 1);
    if (i > data.length) return false;
  }
  return true;
}

function ogg(data) {
  let pages = 0;
  for (let i = 0; i < data.length;) {
    if (tag(data, i) !== "OggS" || data[i + 4] !== 0 || i + 27 > data.length) return false;
    const begin = i + 27 + data[i + 26];
    const end = begin + data.subarray(i + 27, begin).reduce((a, b) => a + b, 0);
    if (end > data.length) return false;
    if (!pages || data[i + 5] & 2) {
      const header = String.fromCharCode(...data.subarray(begin, begin + 8));
      if (!(data[i + 5] & 2) || !((header === "OpusHead" && end - begin >= 19)
        || (header.startsWith("\x01vorbis") && end - begin >= 30))) return false;
    }
    pages++;
    i = end;
  }
  return pages >= 3;
}

function m4a(data, view) {
  if (tag(data, 4) !== "ftyp") return false;
  let audio = false, media = false, codec = false;
  function boxes(start, end, path) {
    for (let i = start; i < end;) {
      if (end - i < 8) return false;
      const type = tag(data, i + 4);
      const size = view.getUint32(i) || end - i;
      if (size < 8 || i + size > end) return false;
      if (type === "mdat" && !path && size > 8) media = true;
      if (path === "/moov/trak/mdia" && type === "hdlr") {
        if (size < 20 || tag(data, i + 16) !== "soun") return false;
        audio = true;
      }
      if (path === "/moov/trak/mdia/minf/stbl" && type === "stsd") {
        if (size < 32 || !["mp4a", "alac"].includes(tag(data, i + 20))) return false;
        codec = true;
      }
      const child = path + "/" + type;
      if (["/moov", "/moov/trak", "/moov/trak/mdia", "/moov/trak/mdia/minf", "/moov/trak/mdia/minf/stbl"].includes(child)
        && !boxes(i + 8, i + size, child)) return false;
      i += size;
    }
    return true;
  }
  return boxes(0, data.length, "") && audio && codec && media;
}

export function audioType(data, extension) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length < 32) return null;
  switch (extension) {
    case "mp3": return mp3(data) ? "audio/mpeg" : null;
    case "ogg": return ogg(data) ? "audio/ogg" : null;
    case "wav": return wav(data, view) ? "audio/wav" : null;
    case "m4a": return m4a(data, view) ? "audio/mp4" : null;
    default: return null;
  }
}
