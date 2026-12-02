// Photo and video uploads, the same calls the website's editor makes to the upload-media function.
// No Electron imports, so it can be tested with plain Node.
const IMAGE_TYPES = { "image/jpeg": "photo.jpg", "image/png": "photo.png", "image/webp": "photo.webp" };
const VIDEO_TYPES = { mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime" };
const IMAGE_MAX = 6 * 1024 * 1024; // the window shrinks photos before sending; this is only a safety stop
const VIDEO_MAX = 50 * 1024 * 1024; // same limit as the website

const toBuffer = (bytes) => (Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes));

async function uploadImage(team, password, { bytes, type } = {}) {
  if (!Object.hasOwn(IMAGE_TYPES, type)) throw new Error("Only JPG, PNG or WEBP photos can be uploaded.");
  const buf = toBuffer(bytes || []);
  if (!buf.length) throw new Error("The photo is empty.");
  if (buf.length > IMAGE_MAX) throw new Error("That photo is still over 6 MB after shrinking. Use a smaller one.");
  const j = await team.upload("upload-media", { password }, { name: IMAGE_TYPES[type], type, bytes: buf });
  if (!j || typeof j.url !== "string" || !j.url) throw new Error("The server did not return a photo address.");
  return { url: j.url, png: type !== "image/jpeg" };
}

function videoType(fileName) {
  return VIDEO_TYPES[(String(fileName).split(".").pop() || "").toLowerCase()] || null;
}

async function uploadVideo(team, password, { bytes, type } = {}) {
  if (!Object.values(VIDEO_TYPES).includes(type)) throw new Error("Only MP4, WEBM or MOV videos can be uploaded.");
  const buf = toBuffer(bytes || []);
  if (!buf.length) throw new Error("The video is empty.");
  if (buf.length > VIDEO_MAX) throw new Error(`That video is ${Math.round(buf.length / 1048576)} MB. The limit is 50 MB. Compress or trim it and try again.`);
  const j = await team.fn("upload-media", { password, action: "sign", type });
  if (!j || typeof j.uploadUrl !== "string" || typeof j.publicUrl !== "string") throw new Error("The server did not start the upload.");
  await team.putSigned(j.uploadUrl, buf, type);
  return { url: j.publicUrl };
}

module.exports = { IMAGE_TYPES, VIDEO_TYPES, IMAGE_MAX, VIDEO_MAX, uploadImage, uploadVideo, videoType };
