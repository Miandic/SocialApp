import { useLayoutEffect, useState } from "react";
import { t } from "../../shared/i18n.js";
import { MAX_FILE_SIZE, referencedMedia } from "../media/resources.js";
import { transferSize } from "./actions.js";

// The caller keys this component by snapshot. For a published document the
// gate sits above both the static preview overlay and the runnable instance.
export function useMediaGate(source, onReady) {
  const [size, setSize] = useState(() => {
    if (!source?.media?.length) return 0;
    try {
      return transferSize(referencedMedia(source));
    } catch {
      // The frame reports invalid references without starting any transfers.
      return 0;
    }
  });
  if (size <= MAX_FILE_SIZE) return null;
  return <MediaConsent size={size} onReady={onReady} onLoad={() => setSize(0)} />;
}

function MediaConsent({ size, onReady, onLoad }) {
  // LivePreview hides a pending snapshot until it can show a frame or a prompt.
  useLayoutEffect(() => { onReady?.(); }, []);
  return (
    <button type="button" className="btn btn-outline" onClick={onLoad}>
      {t("Load files")} · {Math.ceil(size / 1024 ** 2).toLocaleString()} {t("MiB")}
    </button>
  );
}
