// Trusted controls for the media starter markup. These run without enabling
// document scripts, including in old immutable messages with native controls.
function installPlayers(container, labels, action, port, notifyVolume) {
  const icons = {
    Play: "M6 4v16l13-8z",
    Pause: "M6 4h4v16H6z M14 4h4v16h-4z",
    Mute: "M3 9h4l5-4v14l-5-4H3z M16 9q3 3 0 6 M19 6q6 6 0 12",
    Unmute: "M3 9h4l5-4v14l-5-4H3z M16 9l6 6m0-6-6 6",
    Expand: "M4 10V4h6 M14 4h6v6 M20 14v6h-6 M10 20H4v-6",
    Previous: "M15 5l-7 7 7 7",
    Next: "M9 5l7 7-7 7",
  };
  function element(tag, className) {
    const node = document.createElement(tag);
    node.className = className;
    return node;
  }
  function label(button, key) {
    button.setAttribute("aria-label", labels[key]);
    button.title = labels[key];
    if (icons[key]) {
      button.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="' + icons[key] + '"/></svg>';
    }
  }
  function button(key, click) {
    const node = element("button", "df-control");
    node.type = "button";
    label(node, key);
    node.addEventListener("click", click);
    return node;
  }
  function time(seconds) {
    const value = Number.isFinite(seconds) ? Math.floor(seconds) : 0;
    return Math.floor(value / 60) + ":" + String(value % 60).padStart(2, "0");
  }

  let clearView;
  function show(view, cleanup) {
    clearView?.();
    document.documentElement.classList.add("df-viewing");
    view.classList.add("df-active");
    clearView = () => {
      document.documentElement.classList.remove("df-viewing");
      view.classList.remove("df-active");
      cleanup?.();
      clearView = undefined;
    };
  }
  container.onModeChange(mode => {
    if (mode === "inline") clearView?.();
  });

  const players = [];
  port.addEventListener("message", ({ data }) => {
    if (data.type === "volumeInput") players[data.player]?.(data);
  });

  function volumeButton(media) {
    const player = players.length;
    let previous = media.volume || 1;
    let showing = false;
    const silent = () => media.muted || media.volume === 0;
    function toggle() {
      const mute = !silent();
      if (!media.volume) media.volume = previous;
      media.muted = mute;
    }
    function open(touch) {
      const { x, y, width, height } = speaker.getBoundingClientRect();
      showing = true;
      notifyVolume({
        player, event: touch ? "tap" : "hover", anchor: { x, y, width, height },
        volume: media.volume, muted: silent(),
      });
    }
    const speaker = button("Mute", event => {
      if (event.pointerType === "touch" || event.pointerType === "pen" ||
          (!event.pointerType && matchMedia("(hover: none)").matches)) open(true);
      else toggle();
    });
    speaker.addEventListener("pointerenter", event => {
      if (event.isTrusted && event.pointerType === "mouse") open(false);
    });
    speaker.addEventListener("pointerleave", event => {
      if (event.isTrusted && event.pointerType === "mouse") notifyVolume({ player, event: "leave" });
    });
    function refresh() {
      if (media.volume > 0) previous = media.volume;
      label(speaker, silent() ? "Unmute" : "Mute");
      if (showing) notifyVolume({ player, event: "change", volume: media.volume, muted: silent() });
    }
    players.push(data => {
      if (data.close) showing = false;
      else if (data.toggle) toggle();
      else {
        media.volume = data.volume;
        media.muted = data.volume === 0;
      }
    });
    media.addEventListener("volumechange", refresh);
    refresh();
    return speaker;
  }

  function player(media) {
    const video = media.localName === "video";
    const panel = element("div", "df-player");
    media.before(panel);
    media.controls = false;
    panel.append(media);
    const bar = element("div", "df-bar");
    const clock = element("span", "df-time");
    const seek = element("input", "df-seek");
    seek.type = "range";
    seek.min = "0";
    seek.step = "any";
    seek.setAttribute("aria-label", labels.Seek);
    function progress() {
      const duration = Number.isFinite(media.duration) ? media.duration : 0;
      clock.textContent = time(media.currentTime) + " / " + time(duration);
      seek.disabled = !duration;
      seek.max = duration;
      seek.value = media.currentTime;
      seek.setAttribute("aria-valuetext", clock.textContent);
    }
    seek.addEventListener("input", () => { media.currentTime = seek.valueAsNumber; });
    // Synthetic pointer events from the scaled touch viewport have no native range default.
    function scrub(event) {
      if (event.isTrusted || !Number.isFinite(media.duration)) return;
      const rect = seek.getBoundingClientRect();
      media.currentTime = media.duration * Math.max(0, Math.min(1, (event.clientX - rect.x) / rect.width));
    }
    seek.addEventListener("click", scrub);
    seek.addEventListener("pointermove", event => { if (event.buttons) scrub(event); });

    function toggle() {
      if (media.paused) media.play().catch(error => {
        if (error.name !== "AbortError") clock.textContent = labels["Playback failed"];
      });
      else media.pause();
    }
    const play = button("Play", toggle);
    const mute = volumeButton(media);
    const speed = button("Playback speed", openSpeed);
    speed.setAttribute("aria-haspopup", "true");
    function refresh() {
      label(play, media.paused ? "Play" : "Pause");
      speed.textContent = media.playbackRate + "×";
    }
    for (const event of ["play", "pause", "ratechange"]) media.addEventListener(event, refresh);
    for (const event of ["timeupdate", "durationchange", "loadedmetadata"]) media.addEventListener(event, progress);

    async function openSpeed() {
      const { x, y, width, height } = speed.getBoundingClientRect();
      speed.setAttribute("aria-expanded", "true");
      const rate = await action({
        action: "speed", rate: media.playbackRate, anchor: { x, y, width, height },
      });
      if (rate) media.playbackRate = rate;
      speed.setAttribute("aria-expanded", "false");
      speed.focus({ preventScroll: true });
    }
    bar.append(play, clock, mute, speed);
    if (video) {
      media.addEventListener("click", toggle);
      const expand = button("Expand", async () => {
        if (!await container.expand()) return;
        show(panel, () => expand.focus({ preventScroll: true }));
        play.focus({ preventScroll: true });
      });
      bar.append(expand);
    }
    panel.append(seek, bar);
    refresh();
    progress();
  }

  function photo(image) {
    const gallery = image.closest("[data-media-gallery]");
    image.tabIndex = 0;
    image.setAttribute("role", "button");
    image.classList.add("df-photo");
    image.addEventListener("keydown", event => {
      if (!event.repeat && (event.key === "Enter" || event.key === " ")) {
        event.preventDefault();
        open();
      }
    });
    async function open() {
      if (!await container.expand()) return;
      const group = gallery ? Array.from(gallery.querySelectorAll("img")) : [image];
      let index = group.indexOf(image);
      const viewer = element("div", "df-viewer");
      const picture = element("img", "");
      function move(delta) {
        index = (index + delta + group.length) % group.length;
        picture.src = group[index].src;
        picture.alt = group[index].alt;
      }
      move(0);
      viewer.append(picture);
      if (group.length > 1) {
        viewer.append(button("Previous", () => move(-1)), button("Next", () => move(1)));
        viewer.onkeydown = event => {
          if (event.key === "ArrowLeft") move(-1);
          if (event.key === "ArrowRight") move(1);
        };
      }
      document.body.append(viewer);
      show(viewer, () => {
        viewer.remove();
        image.focus({ preventScroll: true });
      });
      viewer.querySelector("button")?.focus({ preventScroll: true });
    }
    image.addEventListener("click", open);
  }

  for (const media of document.querySelectorAll('audio[controls], video[controls][playsinline]')) {
    if (media.matches('[data-df][preload="metadata"][src^="blob:"]')) player(media);
  }
  for (const image of document.querySelectorAll('img[data-df][src^="blob:"]')) {
    if (image.closest("a, button")) continue;
    // The original immutable photo starter has only an alt attribute and a resource.
    if (image.closest("[data-media-gallery]") || image.alt === "Фото") photo(image);
  }
}
