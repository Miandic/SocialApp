// Runs in the opaque frame. These blobs were delivered by the host for this
// snapshot. There is deliberately no RPC to fetch a file by server ID.
export function createMedia({ files, action }) {
  const entries = new Map(files.map(({ ref, name, size, type, blob, url }) => [
    ref, { info: Object.freeze({ ref, name, size, type }), blob, url },
  ]));
  function find(resource) {
    const ref = typeof resource === "string" ? resource.replace(/^media:/, "") : resource?.ref;
    return entries.get(ref);
  }
  function requireFile(resource) {
    const file = find(resource);
    if (!file?.blob) throw new TypeError("Media unavailable");
    return file;
  }
  const media = Object.freeze({
    list: () => Array.from(entries.values(), file => file.info),
    info: resource => find(resource)?.info ?? null,
    blob: async resource => requireFile(resource).blob,
    url: async resource => requireFile(resource).url,
    pick: ({ accept = "" } = {}) => action({ action: "pick", accept }),
    async download(resource, name) {
      const file = resource instanceof Blob ? null : requireFile(resource);
      return action({
        action: "download", blob: file?.blob ?? resource,
        name: name || file?.info.name || resource.name || "download",
      });
    },
  });
  return { media, openLink: url => action({ action: "open", url: String(url) }) };
}
