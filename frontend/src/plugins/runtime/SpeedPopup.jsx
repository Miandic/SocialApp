import { t } from "../../shared/i18n.js";
import PlayerPopup from "./PlayerPopup.jsx";

const rates = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

export default function SpeedPopup({ request, viewport }) {
  const { anchor, rate, finish } = request;
  return (
    <PlayerPopup className="speed-popup" aria-label={t("Playback speed")}
      anchor={anchor} viewport={viewport} finish={finish} width={232} height={330} compactHeight={212}>
      <strong>{t("Playback speed")}</strong>
      <div>
        {rates.map(value => (
          <button type="button" key={value} aria-pressed={rate === value} onClick={() => finish(value)}>
            {value}×
          </button>
        ))}
      </div>
    </PlayerPopup>
  );
}
