import { t } from "../shared/i18n.js";
import { auth } from "../api.js";
import { useTask } from "../shared/hooks.js";

const fields = {
  login: [
    ["name", "login", "Username or email", { autoComplete: "username", autoCapitalize: "none" }],
    ["password", "password", "Password", { type: "password", autoComplete: "current-password" }],
  ],
  register: [
    [
      "username",
      "username",
      "Username",
      { autoComplete: "username", autoCapitalize: "none", minLength: 3, maxLength: 30 },
    ],
    ["email", "email", "Email", { type: "email", autoComplete: "email" }],
    ["password", "password", "Password", { type: "password", autoComplete: "new-password", minLength: 8 }],
    [
      "display-name",
      "display_name",
      "Display name (optional)",
      { autoComplete: "nickname", required: false },
    ],
  ],
};

export default function AuthForm({ mode, navigate, signedIn }) {
  const register = mode === "register";
  const { busy, error, run } = useTask();
  const next = register ? "login" : "register";

  function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const input = Object.fromEntries(new FormData(form));
    if (register && !input.display_name) input.display_name = null;
    run(
      async () => {
        const result = await auth[mode](input);
        if (form.isConnected) signedIn(result);
      },
      register ? t("Registration failed. Try again.") : t("Login failed. Try again."),
    );
  }

  return (
    <div className="auth-container">
      <h1>{register ? t("Register") : t("Login")}</h1>
      <form id={mode + "-form"} onSubmit={submit}>
        {fields[mode].map(([suffix, name, label, props]) => {
          const id = mode + "-" + suffix;
          return (
            <div key={id} className="form-group">
              <label htmlFor={id}>{t(label)}</label>
              <input id={id} name={name} required {...props} />
            </div>
          );
        })}
        <div className="error-msg" id={mode + "-error"} role="alert">
          {t(error)}
        </div>
        <button className="btn auth-submit" aria-disabled={busy} type="submit">
          {register ? t("Register") : t("Login")}
        </button>
      </form>
      <div className="auth-switch">
        {register ? t("Have an account?") : t("No account?")}{" "}
        <button className="view-control" id={"go-" + next} type="button" onClick={() => navigate(next)}>
          {register ? t("Login") : t("Register")}
        </button>
      </div>
    </div>
  );
}
