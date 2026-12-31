import { t } from "../shared/i18n.js";

export default function SubmitButton({ post, compact = false, ...props }) {
  const label = post ? t("Post") : t("Send");
  return (
    <button
      className={compact ? "btn btn-sm document-submit" : "btn document-submit"}
      aria-label={label}
      {...props}
    >
      <span>{label}</span>
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
        <path d="M3 3 22 12 3 21l2-8 10-1-10-1z" />
      </svg>
    </button>
  );
}
