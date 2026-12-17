import { media } from "../../api.js";

export function formatFileSize(bytes) {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function resize(source, width, height, max) {
  const scale = Math.min(max / width, max / height, 1);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

async function prepareImage(file, url) {
  const image = new Image();
  image.src = url;
  await image.decode();
  const { naturalWidth: w, naturalHeight: h } = image;
  const thumb = resize(image, w, h, 80).toDataURL("image/jpeg", 0.5);
  if (file.type !== "image/gif" && file.size > 5 * 1024 * 1024) {
    const canvas = resize(image, w, h, 1920);
    const compressed = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
    if (compressed) file = new File([compressed], file.name, { type: compressed.type });
  }
  return { file, thumb, w, h };
}

async function isVideoSilent(file) {
  if (file.size >= 5 * 1024 * 1024) return false;
  const context = new AudioContext();
  try {
    const audio = await context.decodeAudioData(await file.arrayBuffer());
    for (let channel = 0; channel < audio.numberOfChannels; channel++) {
      const samples = audio.getChannelData(channel);
      for (let i = 0; i < samples.length; i += 256) {
        if (Math.abs(samples[i]) > 0.001) return false;
      }
    }
    return true;
  } catch {
    // A clip without an audio track has no decodable audio.
    return true;
  } finally {
    await context.close();
  }
}

async function prepareVideo(file, url) {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  await new Promise((resolve, reject) => {
    video.onloadedmetadata = () => {
      video.currentTime = Math.min(0.1, video.duration / 2);
    };
    video.onseeked = resolve;
    video.onerror = reject;
    video.src = url;
  });
  const { videoWidth: w, videoHeight: h } = video;
  const thumb = resize(video, w, h, 320).toDataURL("image/jpeg", 0.7);
  return { thumb, w, h, gif_like: await isVideoSilent(file) };
}

export async function prepareAttachment(file, kind) {
  const item = { file, kind, id: crypto.randomUUID() };
  if (kind === "file") return item;
  const url = URL.createObjectURL(file);
  try {
    const prepare = file.type.startsWith("video/") ? prepareVideo : prepareImage;
    return { ...item, ...(await prepare(file, url)) };
  } catch {
    return item;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function upload({ file, kind, thumb, w, h, gif_like }) {
  const [{ url }] = await media.upload([file], { download: kind === "file" });
  return { url, name: file.name, mime: file.type, size: file.size, thumb, w, h, gif_like };
}

export async function sendDraft(attachments, text, send, onFileSent) {
  const mediaItems = attachments.filter((item) => item.kind === "media");
  for (const item of attachments) {
    if (item.kind === "file") {
      await send(JSON.stringify({ _type: "file", ...(await upload(item)) }), "file");
      onFileSent(item.id);
    }
  }
  if (mediaItems.length) {
    const items = await Promise.all(mediaItems.map(upload));
    const content =
      items.length === 1 && !text
        ? { _type: "media", ...items[0] }
        : { _type: "gallery", items, caption: text };
    await send(JSON.stringify(content), "media");
  } else if (text) {
    await send(text, "text");
  }
}
