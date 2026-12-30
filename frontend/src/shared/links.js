const pluginId = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}";
const username = "[a-z0-9_]{3,30}";
const profileRoute = new RegExp(`^#/users/(${username})$`, "i");
const pluginRoute = new RegExp(`^#/plugins/(${pluginId})$`, "i");
const postRoute = new RegExp(`^#/posts/(${pluginId})$`, "i");
const root = location.origin + "/#/";
const escapedRoot = root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const postLink = new RegExp(`(${escapedRoot}(?:plugins/${pluginId}|users/${username}))(?![\\w-])`, "i");

export const profileUrl = (name) => root + "users/" + encodeURIComponent(name);
export const pluginUrl = (id) => root + "plugins/" + id;
export const splitAppLinks = (text) => text.split(postLink);

export function readLink(hash = location.hash) {
  const postId = postRoute.exec(hash)?.[1];
  if (postId) return { page: "post", params: { id: postId } };
  const username = profileRoute.exec(hash)?.[1];
  if (username) return { page: "profile", params: { username } };
  const viewId = pluginRoute.exec(hash)?.[1];
  if (viewId) return { page: "plugin", params: { viewId } };
  return null;
}

export function clearLink() {
  if (readLink()) history.replaceState(null, "", location.pathname + location.search);
}
